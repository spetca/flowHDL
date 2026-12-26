import {useMemo,useState} from 'react';
import type {TPlot} from '../../types/TPlot.ts';
import {duration} from '../../lib/TestMeta.ts';
import {rtlDetail,showValue,sweepColumns,sweepPlot,visibleRows,type SweepResult,type SweepRow,type SweepView} from '../../lib/Sweep.ts';

const PAGE=100;
const outcome={pass:'Pass',fail:'Fail',error:'Error'};

/** The cases of one test. Opening a case runs it again with every signal recorded. */
export default function SweepTable({sweep,name,open,opening,stop,disabled,plot}:{
    sweep:SweepResult; name:string; opening?:number; disabled?:string;
    open:(row:SweepRow)=>void; stop:()=>void; plot:(plots:TPlot[])=>void;
}) {
    const [view,setView]=useState<SweepView>({query:'',issues:false});
    const [limit,setLimit]=useState(PAGE);
    const [axes,setAxes]=useState<{x?:string;y?:string}>({});
    const columns=useMemo(()=>sweepColumns(sweep.names,sweep.rows),[sweep]);
    const rows=useMemo(()=>visibleRows(sweep.rows,columns,view),[sweep,columns,view]);
    const numeric=columns.filter(c=>c.numeric);
    const x=numeric.find(c=>c.key===axes.x) ?? numeric.find(c=>c.key.startsWith('p:'));
    const y=numeric.find(c=>c.key===axes.y) ?? numeric.find(c=>c.key.startsWith('m:')) ?? numeric.find(c=>c!==x);
    const chart=x && y && sweepPlot(rows,x,y,name+' · '+y.label+' by '+x.label);
    const rtl=sweep.rows.some(row=>row.rtl);
    const select=(label:string,value:string|undefined,choose:(key:string)=>void)=><label className="flex items-center gap-2">{label}
        <select aria-label={'Plot '+label} className="settings-button" value={value} onChange={event=>choose(event.target.value)}>
            {numeric.map(c=><option key={c.key} value={c.key}>{c.label}</option>)}
        </select></label>;
    return <section aria-label="Sweep cases" className="mt-3">
        <div className="flex flex-wrap items-center gap-3">
            <input type="search" aria-label="Filter cases" placeholder={'Filter, for example '+sweep.names[0]+'='+showValue(sweep.values[0][0])}
                value={view.query} onChange={event=>{setView({...view,query:event.target.value});setLimit(PAGE);}}
                className="w-64 rounded border border-border bg-[var(--canvas)] px-2 py-1.5"/>
            <label className="flex items-center gap-2"><input type="checkbox" checked={view.issues}
                onChange={event=>{setView({...view,issues:event.target.checked});setLimit(PAGE);}}/>Issues only</label>
            <span className="text-[var(--muted)]">{rows.length===sweep.rows.length ? sweep.rows.length : rows.length+' of '+sweep.rows.length} cases</span>
            {x && y && <div className="ml-auto flex flex-wrap items-center gap-3">
                {select('X',x.key,key=>setAxes({...axes,x:key}))}
                {select('Y',y.key,key=>setAxes({...axes,y:key}))}
                <button className="settings-button" disabled={!chart?.series.length} onClick={()=>chart && plot([chart])}>Plot cases</button>
            </div>}
        </div>
        {disabled && <p className="mt-2 text-[var(--muted)]">{disabled}</p>}
        <div className="mt-2 max-h-96 overflow-auto"><table className="w-full whitespace-nowrap text-left" aria-label="Cases">
            <thead className="sticky top-0 bg-[var(--surface)] text-[var(--muted)]"><tr>
                {columns.map(c=>{
                    const sorted=view.sort?.key===c.key;
                    return <th key={c.key} className="p-2 font-medium" aria-sort={sorted ? view.sort!.descending ? 'descending' : 'ascending' : 'none'}>
                        <button className="hover:text-cyan" onClick={()=>setView({...view,sort:sorted && view.sort!.descending ? undefined : {key:c.key,descending:sorted}})}>
                            {c.label}{sorted ? view.sort!.descending ? ' ↓' : ' ↑' : ''}</button></th>;
                })}
                <th className="p-2 font-medium">Result</th>{rtl && <th className="p-2 font-medium">RTL</th>}
                <th className="p-2 font-medium">Duration</th><th className="p-2 font-medium">Signals</th>
            </tr></thead>
            <tbody>{rows.slice(0,limit).map(row=><tr key={row.index} data-case={row.index} className="border-t border-border hover:bg-cyan/5">
                {columns.map(c=><td key={c.key} className="max-w-48 truncate p-2 font-mono tabular-nums">{showValue(c.read(row))}</td>)}
                <td className={'p-2 '+(row.status==='pass' ? 'text-[var(--wave)]' : 'test-failure')} title={row.error ?? undefined}>{outcome[row.status]}
                    {row.error && <div className="max-w-72 truncate text-[var(--muted)]">{row.error.trim().split('\n').at(-1)}</div>}</td>
                {rtl && <td className={'p-2 '+(!row.rtl || (row.rtl.status==='match' && row.status!=='pass') ? 'text-[var(--muted)]'
                    : row.rtl.status==='match' ? 'text-[var(--wave)]' : 'test-failure')} title={rtlDetail(row)}>
                    {!row.rtl ? 'No capture' : row.rtl.status==='match' ? (row.status==='pass' ? 'Matched' : 'Matches model') : row.rtl.status==='mismatch' ? 'Mismatch' : 'Error'}
                    {row.rtl && row.rtl.status!=='match' && <div className="max-w-72 truncate text-[var(--muted)]">{rtlDetail(row)}</div>}</td>}
                <td className="p-2 tabular-nums">{duration(row.durationMs)}</td>
                <td className="p-2">{opening===row.index
                    ? <button className="settings-button" onClick={stop} title="Stop running this case">Stop</button>
                    : <button className="settings-button" disabled={!!disabled || opening!==undefined} onClick={()=>open(row)}
                        title="Run this case again and record every signal">Open</button>}</td>
            </tr>)}</tbody>
        </table></div>
        {rows.length>limit && <button className="settings-button mt-2" onClick={()=>setLimit(limit+PAGE*5)}>Show more ({rows.length-limit} left)</button>}
    </section>;
}
