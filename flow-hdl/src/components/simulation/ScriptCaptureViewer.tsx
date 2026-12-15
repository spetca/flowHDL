import CaptureTimeline from "./CaptureTimeline.tsx";
import {useState} from "react";
import type {CaptureInspection, ScriptCapture} from "../../lib/ScriptCapture.ts";

export default function ScriptCaptureViewer({captures, inspection, onInspect, showGraph, source, designKey}: {
    source:string; designKey:string; showGraph:()=>void;
    captures: ScriptCapture[]; inspection: CaptureInspection | null;
    onInspect: (value: CaptureInspection) => void;
}) {
    const [run, setRun] = useState(0);
    const [localIndex, setIndex] = useState(0);
    const [filter, setFilter] = useState("");
    const inspectedRun = captures.findIndex(item => item === inspection?.capture);
    const selectedRun = inspectedRun >= 0 ? inspectedRun : Math.min(run, captures.length - 1);
    const capture = captures[selectedRun];
    if (!capture) return <p>No hardware captures in this script.</p>;
    const index = inspection?.capture === capture ? inspection.index : Math.min(localIndex, capture.clocks - 1);
    const move = (value: number) => {setIndex(value); onInspect({capture, index: value, source});};
    const start = Math.max(0, index - 3);
    const columns = Array.from({length: Math.min(8, capture.clocks - start)}, (_, offset) => start + offset);
    const signals = Object.entries(capture.signals).filter(([name]) => name.toLowerCase().includes(filter.toLowerCase()));
    return <div className="flex h-full flex-col bg-[var(--canvas)] text-sm text-[var(--text)]" onKeyDown={event => event.stopPropagation()}>
        <div className="flex flex-wrap items-center gap-3 border-b border-border p-3">
            <label>Capture <select aria-label="Captured script run" value={selectedRun} className="bg-[var(--surface)] p-1" onChange={event => {const next=Number(event.target.value); setRun(next); setIndex(0); onInspect({capture: captures[next], index: 0, source});}}>
                {captures.map((item, n) => <option key={n} value={n}>{n+1} · {item.clocks} samples</option>)}
            </select></label>
            <button onClick={() => move(Math.max(0, index-1))} disabled={index===0}>Previous</button>
            <label>{capture.sequential ? "Clock edge" : "Sample"} <input aria-label="Script capture cursor" type="number" min={capture.sequential ? 1 : 0} max={capture.clocks - (capture.sequential ? 0 : 1)}
                value={index + (capture.sequential ? 1 : 0)} className="w-20 bg-[var(--surface)] p-1" onChange={event => {
                    const next=Number(event.target.value) - (capture.sequential ? 1 : 0);
                    if (Number.isInteger(next) && next>=0 && next<capture.clocks) move(next);
                }} /></label>
            <button onClick={() => move(Math.min(capture.clocks-1, index+1))} disabled={index===capture.clocks-1}>Next</button>
            <button className="rounded border border-border px-2 py-1" disabled={capture.designKey!==designKey} onClick={() => {move(index); showGraph();}}>Show on graph</button>
        </div>
        <div className="flex flex-wrap items-center gap-4 border-b border-border px-3 py-2">
            <CaptureTimeline capture={capture} index={index} move={move}/>
            <span className="text-xs text-[var(--muted)]">{capture.sequential ? "After each rising edge" : "Settled samples"} · Raw values · Read only</span>
        </div>
        {capture.designKey!==designKey && <p className="px-3 pt-2 text-xs text-amber-500">This capture uses a different graph. Wire values are hidden.</p>}
        <input type="search" aria-label="Filter captured signals" placeholder="Filter captured signals…" value={filter} onChange={event=>setFilter(event.target.value)} className="m-3 rounded border border-border bg-[var(--surface)] p-2" />
        <div className="flex-1 overflow-auto">
            <table className="w-full border-collapse text-xs font-mono" aria-label="Exact script waveforms">
                <thead><tr><th className="sticky left-0 bg-[var(--surface)] p-2 text-left">Signal</th>{columns.map(column=><th key={column} className="p-2"><button onClick={()=>move(column)} aria-pressed={column===index}>{column+(capture.sequential?1:0)}</button></th>)}</tr></thead>
                <tbody>{signals.slice(0,100).map(([name, values])=><tr key={name} className="border-t border-border"><th className="sticky left-0 bg-[var(--surface)] p-2 text-left">{name}</th>{columns.map(column=><td key={column} title={values[column]} className={`max-w-48 truncate p-2 ${column===index ? "bg-cyan/10" : ""}`}>{values[column]}</td>)}</tr>)}</tbody>
            </table>
            {signals.length>100 && <p className="p-3">Showing 100 of {signals.length} signals. Filter to inspect the rest.</p>}
        </div>
    </div>;
}
