import type {SavedRun} from '../../lib/SavedRun.ts';
import type {TCenterTab} from '../../types/TCenterTab.ts';
import type {CaptureInspection} from '../../lib/ScriptCapture.ts';

export default function SavedRunViewer({run, path, openTab, inspect, title, designKey}: {
    title:string; designKey:string; run: SavedRun; path: string; openTab: (tab: TCenterTab) => void; inspect: (value: CaptureInspection) => void;
}) {
    return <section className="h-full overflow-auto bg-[var(--canvas)] p-4 text-sm text-[var(--text)]" aria-label="Saved run summary">
        <div className="mx-auto max-w-4xl py-3">
        <p className="text-xs text-[var(--muted)]">{run.date ? new Date(run.date).toLocaleString() : 'Date unavailable'} · <span className={run.failed?'test-failure':undefined}>{run.outcome}</span></p>
        <h2 className="mt-1 break-words text-xl font-semibold">{title}</h2>
        <p className="my-3 text-xs text-[var(--muted)]">Read-only saved results. Opening a run leaves your live simulation and graph unchanged.</p>
        {run.captures.map((capture,i)=><div key={i} className="flex flex-wrap items-center gap-3 border-t border-border py-3">
            <strong>Capture {i+1}</strong>
            <span className="font-mono text-xs">{capture.sequential ? 'Clocks 1–'+capture.clocks : 'Samples 0–'+(capture.clocks-1)}</span>
            <span className="text-xs">{Object.keys(capture.signals).length} signals</span>
            <span className={capture.designKey===designKey ? 'text-[var(--wave)]' : 'text-amber-500'}>{capture.designKey===designKey ? 'Matches current graph' : 'Different graph'}</span>
        </div>)}
        {run.sweep && <p className="border-t border-border py-3">{run.sweep.total} sweep cases. Open the test in the results summary to see them.</p>}
        <div className="flex flex-wrap gap-2">
            {run.captures.length > 0 && <button className="rounded border border-border p-2" onClick={() => {
                openTab({id: `${path}:captures`, kind: 'capture', label: `${title} · saved captures`, captures: run.captures});
                inspect({capture: run.captures[0], index: 0, source:title});
            }}>Inspect saved captures</button>}
            {run.plots.length > 0 && <button className="rounded border border-border p-2" onClick={() => openTab({id: `${path}:plots`, kind: 'plot', label: `${title} · saved plots`, plots: run.plots, testName: run.name})}>Open saved plots</button>}
            {run.waveforms.map(wave => <button key={wave.name} className="rounded border border-border p-2" onClick={() => openTab({id: `${path}:${wave.name}`, kind: 'vcd', label: `${title} · ${wave.name}`, content: wave.content})}>Waveforms · {wave.name}</button>)}
            {run.script !== undefined && <button className="rounded border border-border p-2" onClick={() => openTab({id: `${path}:source`, kind: 'hdl', label: `${title} · executed source`, file: {fileName: 'sim.py', fileContent: run.script!}, readOnly: true})}>View executed source</button>}
        </div>
        {run.error && <pre role="alert" className="mt-4 whitespace-pre-wrap break-words text-xs">{run.error}</pre>}
        {run.console && <pre className="mt-4 whitespace-pre-wrap break-words text-xs" aria-label="Saved run console">{run.console}</pre>}
        <details className="mt-5 break-all text-xs text-[var(--muted)]"><summary>Run folder</summary>{path}</details>
        </div>
    </section>;
}
