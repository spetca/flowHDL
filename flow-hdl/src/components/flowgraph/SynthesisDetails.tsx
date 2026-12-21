import type {SynthesisResult,TimingPath} from '../../lib/SynthesisReport.ts';

const kintex=[['logicLUTs','LUTs'],['flipFlops','Registers'],['blockRAM18Equivalents','RAM (18 Kb)'],['DSP48','DSP48']];
const lattice=[['TRELLIS_COMB','Logic cells'],['TRELLIS_FF','Registers'],['DP16KD','RAM (18 Kb)'],['MULT18X18D','Multipliers']];
type Props={result:SynthesisResult;stale:boolean;show:(path:string[])=>void;highlight:(ids:string[][])=>void};
const readable=(name:string)=>name.replace(/n_([0-9a-f]+)\./g,(_,hex:string)=>
    new TextDecoder().decode(Uint8Array.from(hex.match(/../g)??[],s=>parseInt(s,16)))+' / ');

export default function SynthesisDetails({result,stale,show,highlight}:Props) {
    const {target,report:r}=result;
    const rows=target==='ecp5'?lattice:kintex;
    const t=r.timing;
    const used=(key:string)=>r.resources[key]??(key==='blockRAM18Equivalents'?r.resources.blockRAM18+2*r.resources.blockRAM36:0);
    const exceeds=rows.some(([k])=>r.capacity && used(k)>r.capacity[k]);
    const title=target==='xc7'?'Logic depth':'Routed setup paths';
    function pathRow(path:TimingPath,i:number) {
        return <details key={i} className="py-1">
            <summary className="cursor-pointer break-all">{path.levels!=null && path.levels+' levels '} {path.delayNs!=null && path.delayNs.toFixed(3)+' ns '}
                {readable(path.start)} → {readable(path.end)}</summary>
            {path.reviewPoint && <p className="py-2">Inspect <strong>{path.reviewPoint}</strong> near the middle of this chain. Check for feedback before adding a delay.</p>}
            {path.trace.length>0 ? <div className="flex flex-wrap items-center gap-2 py-2">
                <button disabled={stale} className="border border-border p-1 text-cyan" onClick={()=>highlight(path.trace.map(t=>t.ids))}>Highlight on graph</button>
                {path.trace.map(t=><button disabled={stale} key={JSON.stringify(t.ids)} className="text-cyan hover:underline"
                    onClick={()=>{highlight(path.trace.map(n=>n.ids));show(t.ids)}}>{t.label}</button>)}
            </div> : <p>Mapping removed the original signal names.</p>}
        </details>;
    }
    return <>
        <div className="flex flex-wrap items-center gap-x-5 gap-y-1">
            <strong>{r.device??'7-series'}</strong>
            {r.capacity && <span className={exceeds?'text-[var(--danger)]':''}>{exceeds?'Over resource budget':r.unmappedMemoryCells?'Incomplete mapping':'Within listed counts'}</span>}
            {t && <><strong className={t.slackNs<0?'text-[var(--danger)]':'text-[var(--wave)]'}>
                {t.slackNs<0?'Setup failed':'Setup met'} at {r.clockMHz} MHz</strong>
                <span>Worst slack {t.slackNs.toFixed(3)} ns</span>
                <span>Estimated Fmax {t.fmaxMHz.toFixed(2)} MHz</span></>}
        </div>
        <p className="text-[var(--muted)]">{target==='xc7'?'Pre-placement cell estimate. Packing and routing can change usage. Select Vivado OOC to check timing.':
            t?'Out-of-context setup for clk only. Board I/O and hold timing are outside this check.':'No constrained register-to-register path was reported.'}</p>
        <table aria-label="FPGA resource utilization" className="w-full max-w-2xl text-left">
            <thead><tr><th>Resource</th><th className="text-right">Used</th><th className="text-right">Available</th><th className="text-right">Usage</th></tr></thead>
            <tbody>{rows.map(([key,label])=>{
                const cap=r.capacity?.[key], n=used(key);
                return <tr key={key} className="border-t border-border text-right">
                    <td className="text-left py-1">{label}</td><td>{n.toLocaleString()}</td><td>{cap?.toLocaleString()??'N/A'}</td>
                    <td className={cap && n>cap?'text-[var(--danger)]':''}>{cap?(100*n/cap).toFixed(2)+'%':'N/A'}</td></tr>
            })}</tbody>
        </table>
        {!!r.paths?.length && <div>
            <strong>{title}</strong>
            <p className="text-[var(--muted)]">{target==='xc7'?'Counts LUT, mux, inverter and carry cells between registers. Hard macros are excluded. ':' '}Only traceable signals are highlighted. Inspect long logic chains for a register boundary and align valid and ready before changing latency.</p>
            {r.paths.map(pathRow)}
            <button className="text-cyan" onClick={()=>highlight([])}>Clear highlights</button>
        </div>}
        {!!r.hierarchy?.length && <details><summary className="cursor-pointer">Resources by module</summary>
            <p>Each row excludes children. This separate synthesis keeps module boundaries, so totals can differ.</p>
            <table className="text-left w-full max-w-2xl"><thead><tr><th>Instance</th>{rows.map(([k,l])=><th className="text-right" key={k}>{l}</th>)}</tr></thead>
                <tbody>{r.hierarchy.map(h=><tr key={JSON.stringify(h.ids)}><td>{h.ids.length?
                    <button disabled={stale} className="text-cyan" onClick={()=>show(h.ids)}>{h.label}</button>:h.label}</td>
                    {rows.map(([k])=><td key={k} className="text-right">{h.resources[k]}</td>)}</tr>)}</tbody></table>
        </details>}
        {r.hierarchyText && <details><summary>Vivado hierarchy</summary><pre>{r.hierarchyText}</pre></details>}
        {r.timingText && <details><summary>Vivado timing summary</summary><pre>{r.timingText}</pre></details>}
    </>;
}
