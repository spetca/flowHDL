import type {Build,Check,Simulator} from './Cosimulation.ts';
import type {LineCoverage} from './LineCoverage.ts';
import type {TPlot} from '../types/TPlot.ts';

export type SweepValue = string|number|boolean|null;
export type SweepPlan = {names:string[]; values:SweepValue[][]; total:number};
export type SweepRow = {
    index:number; values:SweepValue[]; status:'pass'|'fail'|'error'; error?:string|null;
    metrics:Record<string,unknown>; clocks:number; durationMs:number; memoryMiB?:number; captureHash:string|null;
    rtl?:{status:'match'|'mismatch'|'error';samples:number;checked:number;total:number;outputs?:number;detail?:string;
        mismatch?:{capture:string;port:string;sample:number;actual:string;expected:string}};
};
/** One test's cases. Signals are not kept. Opening a case runs it again and records them. */
export type SweepResult = SweepPlan & {rows:SweepRow[]; simulator?:Simulator; build?:Build; lineCoverage?:LineCoverage};
export type SweepCase = {index:number;total:number;values:SweepValue[]};

const scalar=(value:unknown):value is SweepValue=>value===null || ['string','number','boolean'].includes(typeof value);

export function parseSweep(value:unknown):SweepResult|undefined {
    if (value===undefined) return;
    const sweep=value as SweepResult;
    if (!sweep || !Array.isArray(sweep.names) || !sweep.names.length || !sweep.names.every(name=>typeof name==='string')
        || !Array.isArray(sweep.values) || sweep.values.length!==sweep.names.length
        || !Number.isSafeInteger(sweep.total) || !Array.isArray(sweep.rows) || sweep.rows.length>sweep.total
        || !sweep.rows.every(row=>row && Number.isSafeInteger(row.index) && ['pass','fail','error'].includes(row.status)
            && Array.isArray(row.values) && row.values.length===sweep.names.length && row.values.every(scalar)
            && !!row.metrics && typeof row.metrics==='object' && !Array.isArray(row.metrics)
            && (!row.rtl || ['match','mismatch','error'].includes(row.rtl.status)))) throw Error('Invalid sweep results.');
    return sweep;
}

export function sweepCounts(rows:SweepRow[]) {
    const counts={pass:0,fail:0,error:0};
    for (const row of rows) counts[row.status]++;
    return counts;
}
export function sweepStatus(rows:SweepRow[]):SweepRow['status'] {
    const {fail,error}=sweepCounts(rows);
    return fail ? 'fail' : error ? 'error' : 'pass';
}
export function describeCase(names:string[],row:SweepRow) {
    return names.map((name,i)=>name+'='+String(row.values[i])).join(', ');
}
export function rtlDetail(row:SweepRow) {
    const diff=row.rtl?.mismatch;
    return diff ? diff.capture+' · '+diff.port+' at sample '+diff.sample+' · model '+diff.expected+', RTL '+diff.actual : row.rtl?.detail ?? '';
}

/** The RTL comparison of a whole sweep, in the same form as that of a single test. */
export function sweepCheck(sweep:SweepResult,captureHash:string,coverageEnabled:boolean):Check|undefined {
    const {simulator,rows}=sweep;
    const compared=rows.filter(row=>row.rtl);
    if (!simulator || !compared.length) return;
    const matched=compared.filter(row=>row.rtl!.status==='match');
    const problem=compared.find(row=>row.rtl!.status==='mismatch') ?? compared.find(row=>row.rtl!.status==='error');
    const samples=matched.reduce((sum,row)=>sum+row.rtl!.samples,0);
    return {simulator,captureHash,coverageEnabled,samples,checked:matched.length,total:sweep.total,
        build:sweep.build,lineCoverage:matched.length===sweep.total ? sweep.lineCoverage : undefined,
        checkedAt:new Date().toISOString(),status:problem?.rtl!.status ?? 'match',
        detail:problem ? describeCase(sweep.names,problem)+' · '+rtlDetail(problem)
            : matched.length+' cases · '+samples+' samples · '+(matched[0]?.rtl!.outputs ?? 0)+' output signals'};
}

export type Column = {key:string;label:string;read:(row:SweepRow)=>unknown;numeric:boolean};
/** Parameters first, then everything that the script stored in meta. */
export function sweepColumns(names:string[],rows:SweepRow[]):Column[] {
    const metrics=new Set<string>();
    for (const row of rows) for (const key of Object.keys(row.metrics)) metrics.add(key);
    const column=(key:string,label:string,read:Column['read']):Column=>{
        const present=rows.map(read).filter(value=>value!==undefined && value!==null);
        return {key,label,read,numeric:!!present.length && present.every(value=>typeof value==='number')};
    };
    return [...names.map((name,i)=>column('p:'+name,name,row=>row.values[i])),
        ...[...metrics].filter(name=>!names.includes(name)).map(name=>column('m:'+name,name,row=>row.metrics[name]))];
}

export function showValue(value:unknown) {
    return value===undefined ? '' : typeof value==='string' ? value : JSON.stringify(value);
}

export type SweepView = {query:string;issues:boolean;sort?:{key:string;descending:boolean}};
/** Filter by text, such as "seed=3" or part of any value, and sort without changing the results. */
export function visibleRows(rows:SweepRow[],columns:Column[],{query,issues,sort}:SweepView) {
    const words=query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const found=rows.filter(row=>(!issues || row.status!=='pass' || (row.rtl && row.rtl.status!=='match')) && words.every(word=>{
        const [name,wanted]=word.split('=',2);
        if (wanted!==undefined) return columns.some(c=>c.label.toLowerCase()===name && showValue(c.read(row)).toLowerCase()===wanted);
        return columns.some(c=>showValue(c.read(row)).toLowerCase().includes(word));
    }));
    const column=sort && columns.find(c=>c.key===sort.key);
    const read=column ? column.read : (row:SweepRow)=>row.index;
    const order=(a:unknown,b:unknown)=>typeof a==='number' && typeof b==='number' ? a-b : showValue(a).localeCompare(showValue(b));
    return found.sort((a,b)=>order(read(a),read(b))*(sort?.descending ? -1 : 1) || a.index-b.index);
}

/** Room around the points, so those at the edge are drawn whole. */
function padded(values:number[]):[number,number] {
    const low=values.reduce((a,b)=>Math.min(a,b)), high=values.reduce((a,b)=>Math.max(a,b));
    const room=(high-low)*0.05 || Math.abs(high)*0.05 || 1;
    return [low-room,high+room];
}

/** One value against another, with passed and failed cases as separate series. */
export function sweepPlot(rows:SweepRow[],x:Column,y:Column,title:string):TPlot {
    const point=(row:SweepRow)=>[x.read(row),y.read(row)];
    const usable=rows.filter(row=>point(row).every(value=>typeof value==='number' && Number.isFinite(value)));
    const series=([['Passed',true],['Not passed',false]] as const).flatMap(([label,pass])=>{
        const chosen=usable.filter(row=>(row.status==='pass')===pass);
        return chosen.length ? [{label,x:chosen.map(row=>Number(x.read(row))),data:chosen.map(row=>Number(y.read(row)))}] : [];
    });
    return {type:'scatter',title,xlabel:x.label,ylabel:y.label,series,
        ...(usable.length ? {xlim:padded(series.flatMap(s=>s.x)),ylim:padded(series.flatMap(s=>s.data))} : {}),
        provenance:usable.length+' sweep cases · recorded values, not a hardware capture'};
}
