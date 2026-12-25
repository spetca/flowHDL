import {mergeCoverage,validCoverage,type LineCoverage} from './LineCoverage.ts';
import {testQueue,Stopped,type JobStatus} from './TestQueue.ts';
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

async function replay(owner:string, capture:Capture, simulator:Simulator, coverage:boolean, log:(text:string)=>void,
    update?:(status:JobStatus)=>void) {
    return testQueue.run(owner,{kind:'rtl',payload:{simulator,coverage,...replayData(capture)}},async id=>{
        const {body}=await testQueue.result(id);
        if (body.error || !body.result) throw Error(body.error || 'RTL check failed');
        return body.result as Report;
    },status=>{
        if (status.log) log(status.log);
        update?.(status);
    });
}

export async function cosimulate(owner:string, json:string, simulator:Simulator, hash:string, log:(s:string)=>void, index?:number, collect=true,
    update?:(status:JobStatus)=>void):Promise<Check> {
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
            const report=await replay(owner,capture,simulator,coverageEnabled,log,update);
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
        if (error instanceof Stopped) throw error;
        return result('error',error instanceof Error ? error.message : String(error));
    }
}
