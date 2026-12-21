export type Trace = {ids:string[]; label:string};
export type TimingPath = {reviewPoint?:string|null;start:string;end:string;levels?:number;delayNs?:number;slackNs?:number;trace:Trace[]};
export type SynthesisReport = {
    resources:Record<string, number>; cells:Record<string, number>; toolVersion:string;
    sourceFingerprint:string; warnings:string[]; log:string; unmappedMemoryCells:number;
    device?:string; capacity?:Record<string,number>; clockMHz?:number;
    paths?:TimingPath[]; timing?:{slackNs:number;fmaxMHz:number};
    hierarchy?:(Trace & {resources:Record<string,number>})[];
    hierarchyText?:string; timingText?:string;
};
export type SynthesisResult = {report:SynthesisReport;snapshot:string;target:string};

export function parseSynthesisReport(text:string): SynthesisResult {
    if (new TextEncoder().encode(text).length>1024*1024) throw Error('Report exceeds 1 MiB');
    const v=JSON.parse(text);
    const counts=(x:unknown)=>!!x && typeof x==='object' && !Array.isArray(x) &&
        Object.values(x).every(n=>Number.isSafeInteger(n)&&n>=0);
    const trace=(t:Trace)=>t && typeof t.label==='string' && Array.isArray(t.ids) && t.ids.every(id=>typeof id==='string');
    const keys=v?.target==='ecp5'?['TRELLIS_COMB','TRELLIS_FF','DP16KD','MULT18X18D']:
        ['logicLUTs','flipFlops','DSP48',v?.resources?.blockRAM18Equivalents!=null?'blockRAM18Equivalents':'blockRAM18'];
    if (!v || v.format!=='flow-utilization' || v.formatVersion!==1 ||
        !['xc7','vivado','ecp5'].includes(v.target) || !counts(v.resources) || !counts(v.cells) ||
        !keys.every(k=>k in v.resources) || (v.capacity!=null && (!counts(v.capacity)||!keys.every(k=>v.capacity[k]>0))) ||
        (v.clockMHz!=null && (!Number.isFinite(v.clockMHz)||v.clockMHz<1||v.clockMHz>1000)) ||
        (v.timing!=null && (v.target==='xc7'||!Number.isFinite(v.timing.slackNs)||!Number.isFinite(v.timing.fmaxMHz))) ||
        (v.paths!==undefined && (!Array.isArray(v.paths)||!v.paths.every((p:TimingPath)=>p&&typeof p.start==='string'
            &&typeof p.end==='string'&&(p.reviewPoint==null||typeof p.reviewPoint==='string')&&Array.isArray(p.trace)&&p.trace.every(trace)
            &&[p.levels,p.slackNs,p.delayNs].every(n=>n===undefined||Number.isFinite(n))))) ||
        (v.hierarchy!==undefined && (!Array.isArray(v.hierarchy)||!v.hierarchy.every((r:Trace & {resources:unknown})=>trace(r)&&counts(r.resources)))) ||
        ![v.device,v.hierarchyText,v.timingText,v.editorSnapshot].every(x=>x==null||typeof x==='string') ||
        typeof v.toolVersion!=='string'||typeof v.log!=='string'||typeof v.sourceFingerprint!=='string'||
        !/^sha256:[a-f0-9]{64}$/.test(v.sourceFingerprint)||!Array.isArray(v.warnings)||
        !v.warnings.every((w:unknown)=>typeof w==='string')||!Number.isSafeInteger(v.unmappedMemoryCells)||v.unmappedMemoryCells<0)
        throw Error('Unsupported Flow synthesis report');
    return {report:v,target:v.target,snapshot:v.editorSnapshot??''};
}
