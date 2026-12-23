import {mergeCoverage,validCoverage,type LineCoverage} from './LineCoverage.ts';
import {API_BASE} from './ApiBase.ts';
import {digest} from './RtlTrace.ts';
import type {TestMeta} from './TestMeta.ts';

export const simulators = {icarus:'Icarus Verilog',verilator:'Verilator',questa:'QuestaSim (experimental)'};
export type Simulator = keyof typeof simulators;
export type Build = {
    compiler:string;
    tool:string;
    versions:Record<string,string|null>;
    files:Record<string,string>;
};
export type ToolIdentity = {compiler:string;tools:Record<Simulator,string>};

export function validBuild(build:Build) {
    const hash=(value:unknown)=>typeof value==='string' && /^[a-f0-9]{64}$/.test(value);
    return !!build && hash(build.compiler) && hash(build.tool) &&
        !!build.files && typeof build.files==='object' && Object.keys(build.files).length>0 &&
        Object.entries(build.files).every(([file,digest])=>file.endsWith('.v') && hash(digest));
}

export function sameBuild(check:Check, inventory?:ToolIdentity) {
    return !!inventory && !!check.build && validBuild(check.build) && check.build.compiler===inventory.compiler
        && check.build.tool===inventory.tools?.[check.simulator];
}

export type Check = {
    build?:Build;
    simulator:Simulator;
    checkedAt:string;
    status:'match'|'mismatch'|'error';
    detail:string;
    samples:number;
    checked:number;
    total:number;
    captureHash:string;
    lineCoverage?:LineCoverage;
    coverageEnabled?:boolean;
};
type Report = {
    build:Build;
    error?:string;
    rtlMatches:boolean;
    lineCoverage?:LineCoverage;
    clocks:number;
    outputs:number;
    mismatch?:{port:string;sample:number;actual:string;expected:string};
};
type Capture = {id:string;module:unknown;designRevision:string;signals:unknown;clocks:number;request?:{controls?:{reset?:boolean[]}}};
const replayData=(c:Capture)=>({module:c.module,designRevision:c.designRevision,clocks:c.clocks,
    signals:c.signals,reset:c.request?.controls?.reset ?? []});

export async function captureHash(json:string) {
    const captures:Capture[]=JSON.parse(json).captures ?? [];
    if (!captures.length) return;
    // The graph hash already covers the hardware. Ignore canvas layout and transient UI data.
    return digest(JSON.stringify(captures.map(c=>[c.designRevision,c.clocks,c.signals,c.request?.controls?.reset ?? []])));
}

export function sameRun(a:TestMeta|undefined,b:TestMeta) {
    return !!a && !!b.captureHash && a.captureHash===b.captureHash && a.designHash===b.designHash && a.scriptHash===b.scriptHash;
}

async function replay(capture:Capture, simulator:Simulator, coverage:boolean, log:(text:string)=>void) {
    const response=await fetch(API_BASE+'/api/scripts/cosim',{
        method:'POST',headers:{'Content-Type':'application/json',Accept:'application/x-ndjson'},
        body:JSON.stringify({simulator,coverage,...replayData(capture)})
    });
    if (!response.headers.get('content-type')?.includes('application/x-ndjson')) {
        const report:Report=await response.json();
        if (!response.ok || report.error) throw Error(report.error || 'RTL check failed');
        return report;
    }
    const reader=response.body!.pipeThrough(new TextDecoderStream()).getReader();
    let pending='', report:Report|undefined;
    while (true) {
        const {done,value}=await reader.read();
        if (done) break;
        const lines=(pending+value).split('\n');
        pending=lines.pop()!;
        for (const line of lines) {
            if (!line) continue;
            const event=JSON.parse(line);
            if (event.log) log(event.log);
            if (event.error) throw Error(event.error);
            if (event.result) report=event.result;
        }
    }
    if (!report) throw Error('Simulator closed without a comparison result.');
    return report;
}

export async function cosimulate(json:string, simulator:Simulator, hash:string, log:(s:string)=>void, index?:number, collect=true):Promise<Check> {
    const all:Capture[]=JSON.parse(json).captures;
    const captures=index===undefined ? all : [all[index]];
    const coverageEnabled=simulator==='verilator' && collect;
    const coverage:LineCoverage[]=[];
    let build:Build|undefined;
    let samples=0, checked=0, outputs=0;
    const result=(status:Check['status'],detail:string):Check=>({
        coverageEnabled,build,
        lineCoverage:coverage.length===all.length ? mergeCoverage(coverage) : undefined,
        status,detail,simulator,samples,checked,total:all.length,captureHash:hash,checkedAt:new Date().toISOString()
    });
    try {
        for (const capture of captures) {
            log('\n'+capture.id+' · '+simulators[simulator]+' · '+capture.clocks+' clocks\n');
            const report=await replay(capture,simulator,coverageEnabled,log);
            if (!validBuild(report.build)) throw Error('Missing RTL build information. Restart Flow and retry.');
            if (build && JSON.stringify(build)!==JSON.stringify(report.build))
                throw Error('The RTL build changed during comparison. Rerun the test.');
            build=report.build;
            if(coverageEnabled && report.lineCoverage && validCoverage(report.lineCoverage))
                coverage.push(report.lineCoverage);
            const diff=report.mismatch;
            if (diff) return result('mismatch',capture.id+' · '+diff.port+' at sample '+diff.sample+' · model '+diff.expected+', RTL '+diff.actual);
            if (report.rtlMatches!==true || report.clocks!==capture.clocks || !(report.outputs>0)) throw Error('Incomplete output comparison.');
            samples+=report.clocks;
            outputs=report.outputs;
            checked++;
        }
        return result('match',(index===undefined ? '' : captures[0].id+' · ')+samples+' samples · '+outputs+' output signals');
    } catch (error) {
        return result('error',error instanceof Error ? error.message : String(error));
    }
}
