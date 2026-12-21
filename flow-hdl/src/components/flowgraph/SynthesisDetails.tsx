import type {SynthesisResult,TimingPath} from '../../lib/SynthesisReport.ts';

const kintex=[['logicLUTs','LUTs'],['flipFlops','Registers'],['blockRAM18Equivalents','RAM (18 Kb)'],['DSP48','DSP48']];
const lattice=[['TRELLIS_COMB','Logic cells'],['TRELLIS_FF','Registers'],['DP16KD','RAM (18 Kb)'],['MULT18X18D','Multipliers']];
type Props={result:SynthesisResult;stale:boolean;show:(path:string[],enterModule?:boolean)=>void;highlight:(ids:string[][])=>void};
const readable=(name:string)=>name.replace(/n_([0-9a-f]+)\./g,(_,hex:string)=>
    new TextDecoder().decode(Uint8Array.from(hex.match(/../g)??[],s=>parseInt(s,16)))+' / ');

export default function SynthesisDetails({result,stale,show,highlight}:Props) {
    const {target,report:r}=result;
    const rows=target==='ecp5'?lattice:target==='vivado'
        ? [...kintex.map(([key,label])=>[key,key==='DSP48'?'DSPs':label]),['URAM','UltraRAM']]
            .filter(([key])=>r.resources[key]!=null)
        : kintex;
    const complete=target!=='vivado'||(rows.length>=4 && kintex.every(([k])=>r.resources[k]!=null && r.capacity?.[k]!=null)
        && rows.every(([k])=>r.capacity?.[k]!=null));
    const estimate=r.clockEstimate;
    const t=estimate??r.timing;
    const used=(key:string)=>r.resources[key]??(key==='blockRAM18Equivalents'?r.resources.blockRAM18+2*r.resources.blockRAM36:0);
    const exceeds=rows.some(([k])=>r.capacity && used(k)>r.capacity[k]);
    const reference=estimate?.target==='ecp5';
    const timingDevice=estimate?.device??r.device;
    const title=target==='xc7'?'Logic depth':'Routed setup paths';
    function pathRow(path:TimingPath,i:number) {
        return <details key={i} className="synth-path">
            <summary><span className="synth-length">{path.levels!=null && path.levels+' levels '} {path.delayNs!=null && path.delayNs.toFixed(3)+' ns '}
                </span><span>{readable(path.start)}</span> <span className="text-cyan">→</span> <span>{readable(path.end)}</span></summary>
            {path.reviewPoint && <p className="py-2">Inspect <strong>{path.reviewPoint}</strong> near the middle of this chain. Check for feedback before adding a delay.</p>}
            {path.trace.length>0 ? <div className="flex flex-wrap items-center gap-2 py-2">
                <button disabled={stale} className="border border-border p-1 text-cyan" onClick={()=>highlight(path.trace.map(t=>t.ids))}>Highlight on graph</button>
                {path.trace.map(t=><button disabled={stale} key={JSON.stringify(t.ids)} className="text-cyan hover:underline"
                    onClick={()=>{highlight(path.trace.map(n=>n.ids));show(t.ids)}}>{t.label}</button>)}
            </div> : <p>Mapping removed the original signal names.</p>}
        </details>;
    }
    return <>
        <div className="synth-summary">
            <section className="synth-card" aria-label="Clock estimate">
                <div className="synth-heading">
                    <h3>{reference?'ECP5 reference timing':'Timing'}</h3>
                    {t && <span className={t.slackNs<0?'synth-fail':'synth-pass'}>{t.slackNs<0?'Setup failed':'Setup met'}</span>}
                </div>
                <div className="synth-device" title={estimate?.toolVersion??r.toolVersion}>{timingDevice}</div>
                {t ? <>
                    <dl className="synth-metrics">
                        <div><dt>Estimated Fmax</dt><dd>{t.fmaxMHz.toFixed(2)} <small>MHz</small></dd></div>
                        <div><dt>Target</dt><dd>{r.clockMHz} <small>MHz</small></dd></div>
                        <div><dt>Worst slack</dt><dd className={t.slackNs<0?'synth-fail':'synth-pass'}>{t.slackNs.toFixed(3)} <small>ns</small></dd></div>
                    </dl>
                    <p>{reference?'This estimate applies only to the ECP5.':'Setup for clk only. Check hold and board I/O separately.'}</p>
                </> : <p>{target==='xc7'?'Clock speed requires a routed design.':'No constrained register-to-register path was reported.'}</p>}
            </section>
            <section className="synth-card">
                <div className="synth-heading">
                    <h3>Resources</h3>
                    {r.capacity && (complete||exceeds) && <span className={exceeds||r.unmappedMemoryCells?'synth-fail':''}>{exceeds?'Over budget':r.unmappedMemoryCells?'Incomplete mapping':'Within budget'}</span>}
                </div>
                <div className="synth-device">{r.device??'7-series'}{target==='xc7'?' · Yosys estimate':''}</div>
        {!rows.length && <p>See Vivado utilization below for this device.</p>}
        <table hidden={!rows.length} aria-label="FPGA resource utilization" className="w-full text-left">
            <thead><tr><th>Resource</th><th className="text-right">Used</th><th className="text-right">Capacity</th><th className="text-right">Usage</th></tr></thead>
            <tbody>{rows.map(([key,label])=>{
                const cap=r.capacity?.[key], n=used(key);
                return <tr key={key} className="border-t border-border text-right">
                    <td className="text-left py-1">{label}</td><td>{n.toLocaleString()}</td><td>{cap?.toLocaleString()??'N/A'}</td>
                    <td className={cap && n>cap?'text-[var(--danger)]':''}>{cap?(100*n/cap).toFixed(2)+'%':'N/A'}</td></tr>
            })}</tbody>
        </table>
            </section>
        </div>
        {!!r.paths?.length && <details className="synth-paths">
            <summary>{title} ({r.paths.length}) <span className="synth-length">{target==='xc7' ? 'Longest chain · '+r.paths[0].levels+' levels' : ''}</span></summary>
            {target==='xc7' && <p className="text-[var(--muted)]">Mapped cells between registers. Excludes hard macros.</p>}
            {r.paths.map(pathRow)}
            <button className="text-cyan" onClick={()=>highlight([])}>Clear highlights</button>
        </details>}
        {!!r.hierarchy?.length && <details><summary className="cursor-pointer">Resources by module</summary>
            <p>Each row excludes children. This separate synthesis keeps module boundaries, so totals can differ.</p>
            <table className="text-left w-full max-w-2xl"><thead><tr><th>Instance</th>{rows.map(([k,l])=><th className="text-right" key={k}>{l}</th>)}</tr></thead>
                <tbody>{r.hierarchy.map(h=><tr key={JSON.stringify(h.ids)}><td>{h.ids.length?
                    <button disabled={stale} className="text-cyan" onClick={()=>show(h.ids,true)}>{h.label}</button>:h.label}</td>
                    {rows.map(([k])=><td key={k} className="text-right">{h.resources[k]}</td>)}</tr>)}</tbody></table>
        </details>}
        {r.utilizationText && <details><summary>Vivado utilization</summary><pre>{r.utilizationText}</pre></details>}
        {r.hierarchyText && <details><summary>Vivado hierarchy</summary><pre>{r.hierarchyText}</pre></details>}
        {r.timingText && <details><summary>Vivado timing summary</summary><pre>{r.timingText}</pre></details>}
    </>;
}
