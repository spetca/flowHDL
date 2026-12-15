import {useEdgeDisplay} from '../../context/EdgeDisplayContext.tsx';

export default function SimulationDisplayControls() {
    const {simValueMode, setSimValueMode} = useEdgeDisplay();
    return <div className="flex items-center gap-2 text-xs">
        <span className="text-[var(--muted)]">Sim values</span>
        <div role="group" aria-label="Simulation value format" className="flex rounded border border-border">
            {(['raw', 'actual'] as const).map(mode => <button key={mode} aria-pressed={simValueMode === mode}
                title={mode === 'raw' ? 'Stored integer value' : 'Fixed-point value: raw × 2⁻ᶠ; integers are unchanged'}
                onClick={() => setSimValueMode(mode)}
                className={`rounded px-3 py-2 capitalize focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--accent)] ${simValueMode === mode ? 'bg-cyan/10 text-cyan' : 'text-[var(--text)]'}`}>{mode}</button>)}
        </div>
        <details className="relative">
            <summary className="cursor-pointer rounded px-2 py-2 text-[var(--muted)] focus-visible:outline" aria-label="How hardware simulation works">HDL sim ⓘ</summary>
            <div className="absolute right-0 top-full z-50 w-80 rounded border border-border bg-[var(--surface)] p-3 text-[var(--text)] shadow-lg">
                <p>Run and Tick automatically generate and elaborate the current graph’s Amaranth hardware model in memory. Generate HDL exports files; it is not a prerequisite for simulation.</p>
                <p className="mt-2">Diagram values come from that hardware simulation, or the selected saved capture—not a separate behavioral graph simulator. Exported Verilog is not what this simulator executes.</p>
                <p className="mt-2">Raw shows stored integers. Actual applies each signal’s fractional bits to real/imaginary components and all lanes. This changes display only; hover a value to see both representations.</p>
            </div>
        </details>
    </div>;
}
