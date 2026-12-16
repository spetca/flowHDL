import {mergeCoverage,validCoverage,type LineCoverage} from './LineCoverage.ts';
import {API_BASE} from './ApiBase.ts';
import {digest} from './RtlTrace.ts';
import type {TestMeta} from './TestMeta.ts';

export const simulators = {icarus:'Icarus Verilog',verilator:'Verilator',questa:'QuestaSim (experimental)'};
export type Simulator = keyof typeof simulators;
export type Check = {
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
    let samples=0, checked=0, outputs=0;
    const result=(status:Check['status'],detail:string):Check=>({
        coverageEnabled,
        lineCoverage:coverage.length===all.length ? mergeCoverage(coverage) : undefined,
        status,detail,simulator,samples,checked,total:all.length,captureHash:hash,checkedAt:new Date().toISOString()
    });
    try {
        for (const capture of captures) {
            log('\n'+capture.id+' · '+simulators[simulator]+' · '+capture.clocks+' clocks\n');
            const report=await replay(capture,simulator,coverageEnabled,log);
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
