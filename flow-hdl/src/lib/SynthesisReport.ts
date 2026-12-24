import {synthesisTargets} from './SynthesisTargets.ts';

export type Trace = {ids:string[]; label:string};
export type TimingPath = {reviewPoint?:string|null;start:string;end:string;levels?:number;delayNs?:number;slackNs?:number;trace:Trace[]};
export type ClockEstimate = {
    target:string; device:string; fmaxMHz:number; slackNs:number; toolVersion:string;
};
export type SynthesisReport = {
    clockEstimate?:ClockEstimate;
    resources:Record<string, number>; cells:Record<string, number>; toolVersion:string;
    sourceFingerprint:string; warnings:string[]; log:string; unmappedMemoryCells:number;
    device?:string; capacity?:Record<string,number>; clockMHz?:number;
    paths?:TimingPath[]; timing?:{slackNs:number;fmaxMHz:number};
    hierarchy?:(Trace & {resources:Record<string,number>})[];
    utilizationText?:string; hierarchyText?:string; timingText?:string;
};
export type SynthesisResult = {report:SynthesisReport;snapshot:string;target:string};

function validEstimate(e: ClockEstimate, report: SynthesisReport) {
    const target=synthesisTargets[e.target];
    return target?.timing==='routed' &&
        (target.referenceFamily ? e.device in target.parts : !!report.device && e.device===report.device) &&
        typeof e.toolVersion==='string' && Number.isFinite(e.fmaxMHz) && e.fmaxMHz>0 &&
        Number.isFinite(e.slackNs) && !!report.clockMHz &&
        Math.abs(1000/report.clockMHz - 1000/e.fmaxMHz - e.slackNs)<0.001;
}

export function clockEstimate(base:SynthesisReport, routed:SynthesisReport, target:string):ClockEstimate {
    if (routed.sourceFingerprint!==base.sourceFingerprint || routed.clockMHz!==base.clockMHz)
        throw Error('Timing and utilization refer to different designs or clocks.');
    if (!routed.timing) throw Error('No constrained register-to-register path was reported.');
    const estimate={target, device:routed.device??'', toolVersion:routed.toolVersion, ...routed.timing};
    if (!validEstimate(estimate,base)) throw Error('Unexpected timing device or clock result.');
    return estimate;
}

export function parseSynthesisReport(text:string): SynthesisResult {
    if (new TextEncoder().encode(text).length>1024*1024) throw Error('Report exceeds 1 MiB');
    const v=JSON.parse(text);
    const counts=(x:unknown)=>!!x && typeof x==='object' && !Array.isArray(x) &&
        Object.values(x).every(n=>Number.isSafeInteger(n)&&n>=0);
    const trace=(t:Trace)=>t && typeof t.label==='string' && Array.isArray(t.ids) && t.ids.every(id=>typeof id==='string');
    const target=typeof v?.target==='string' && Object.hasOwn(synthesisTargets,v.target)?synthesisTargets[v.target]:undefined;
    // Which counts a tool reports for a part that Flow does not list is up to the tool, which also gives them as text.
    const reportsText=!!target?.anyPart && typeof v.utilizationText==='string' && !!v.utilizationText;
    const keys=reportsText?[]:Object.keys(target?.resources??{}).filter(key=>!target?.optionalResources?.includes(key))
        .map(key=>key==='blockRAM18Equivalents'&&v.resources?.[key]==null?'blockRAM18':key);
    if (!target || v.format!=='flow-utilization' || v.formatVersion!==1 ||
        !counts(v.resources) || !counts(v.cells) ||
        !keys.every(k=>k in v.resources) || (v.capacity!=null && (!counts(v.capacity)||!keys.every(k=>v.capacity[k]>0))) ||
        (v.clockMHz!=null && (!Number.isFinite(v.clockMHz)||v.clockMHz<1||v.clockMHz>1000)) ||
        (v.clockEstimate!=null && (!target.timedBy?.includes(v.clockEstimate.target)||!validEstimate(v.clockEstimate,v))) ||
        (v.timing!=null && (target.timing!=='routed'||!Number.isFinite(v.timing.slackNs)||!Number.isFinite(v.timing.fmaxMHz))) ||
        (v.paths!==undefined && (!Array.isArray(v.paths)||!v.paths.every((p:TimingPath)=>p&&typeof p.start==='string'
            &&typeof p.end==='string'&&(p.reviewPoint==null||typeof p.reviewPoint==='string')&&Array.isArray(p.trace)&&p.trace.every(trace)
            &&[p.levels,p.slackNs,p.delayNs].every(n=>n===undefined||Number.isFinite(n))))) ||
        (v.hierarchy!==undefined && (!Array.isArray(v.hierarchy)||!v.hierarchy.every((r:Trace & {resources:unknown})=>trace(r)&&counts(r.resources)))) ||
        ![v.device,v.utilizationText,v.hierarchyText,v.timingText,v.editorSnapshot].every(x=>x==null||typeof x==='string') ||
        typeof v.toolVersion!=='string'||typeof v.log!=='string'||typeof v.sourceFingerprint!=='string'||
        !/^sha256:[a-f0-9]{64}$/.test(v.sourceFingerprint)||!Array.isArray(v.warnings)||
        !v.warnings.every((w:unknown)=>typeof w==='string')||!Number.isSafeInteger(v.unmappedMemoryCells)||v.unmappedMemoryCells<0)
        throw Error('Unsupported Flow synthesis report');
    return {report:v,target:v.target,snapshot:v.editorSnapshot??''};
}
