import React, { useState } from "react";
import type {VectorPlayback} from "../simulation/useVectorWaveform.ts";
import {visibleSignalsAt} from '../../lib/SignalNames.ts';
import ProjectFiles from './ProjectFiles.tsx';
import VectorSets from '../simulation/VectorSets.tsx';
import type {VectorSet} from '../../lib/VectorSets.ts';
import {compileStimulus, sampleAt, sampleText, vectorLength, physicalInputNames, type SimulationInput} from "../../lib/SimulationInputs.ts";
import { ChevronDown, ChevronLeft, ChevronRight, FolderOpen, Play, RotateCcw, Save, Trash2, X, FlaskConical } from "lucide-react";
import { TFileMeta } from "../../hooks/controls/FileManagerHooks.ts";
import { TSimSignals, StepControls, TBatchResult, TTestResult, TProbeManifestEntry } from "../../hooks/simulation/SimulationHooks.ts";
import { TTest } from "../../types/TTest.ts";
import { TCenterTab } from "../../types/TCenterTab.ts";
import {plotCapturedProbes} from "../../lib/NativePlots.ts";
import {emitter} from "../../events/Emitter.ts";
import {experimentStarter} from "../../lib/ExperimentScript.ts";
import {scriptOutcome} from '../../lib/ScriptOutcome.ts';

function downloadFile(fileName: string, content: string) {
    const blob = new Blob([content], { type: "text/plain" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a"); a.href = url; a.download = fileName; a.click();
    URL.revokeObjectURL(url);
}

// ─── Types ───────────────────────────────────────────────────────────────────



type Props = {
    vectorSets:VectorSet[]
    setVectorSets:(sets:VectorSet[])=>void
    vectorsOpen:boolean
    playback:VectorPlayback | null
    toggleWaveform:()=>void
    signalUnits:boolean
    setSignalUnits:(next:boolean)=>void
    workspace: import("../../lib/Workspace.ts").Workspace
    onRemoveTest: (id: string) => void
    activeTab: string
    open: boolean
    setOpen: (v: boolean) => void
    // File explorer
    projectPath: string | null
    protectedPaths?: string[]
    generatedFiles: TFileMeta[]
    saveProject: () => void
    openProject: () => void
    onOpenGraph: (path: string, view?: 'graph' | 'json') => Promise<boolean>
    clearGraph: () => void
    tests: TTest[]
    setTests: React.Dispatch<React.SetStateAction<TTest[]>>
    runTest: import("../../lib/TestExecution.ts").RunTest
    showResult:(id:string)=>void
    onOpenTab: (tab: TCenterTab) => void
    // Sim
    edgeView: {showCaptured: boolean; setShowCaptured: (value: boolean) => void} | null
    beforeEdge: boolean
    simClock: number
    simSignals: TSimSignals | null
    simInterpreted: Record<string, number> | null
    simInputs: Record<string, number>
    inputSignals: SimulationInput[]
    isSimulating: boolean
    tick: (clocks?: number, controls?: StepControls) => Promise<TBatchResult | null>
    resetSim: () => void
    setInput: (name: string, value: number) => void
    runBatch: (inputs: Record<string, number[]>, options?: {vcd?: boolean}) => Promise<TBatchResult | null>
    batchResult: TBatchResult | null
    isBatchRunning: boolean
    vectorInputs: Record<string, string>
    setVectorInputs: React.Dispatch<React.SetStateAction<Record<string, string>>>
    probeManifest: TProbeManifestEntry[]
    selectedProbeIds: string[]
    setSelectedProbeIds: React.Dispatch<React.SetStateAction<string[]>>
    // When drilled into a subsystem, the prefix used to filter signals from the flat sim
    // e.g. "Subsystem." — signals in batchResult/simSignals with this prefix are shown,
    // with the prefix stripped for display. null = top-level view.
    subsystemPrefix: string | null
    drillLevel: number  // breadCrumbs.length — used to reset sim UI on navigation
}

// ─── Small components ─────────────────────────────────────────────────────────

const SectionHeader = ({ label, children }: { label: string; children?: React.ReactNode }) => (
    <div className="sidebar-section-heading flex items-center justify-between">
        <span>{label}</span>
        {children}
    </div>
);

const statusDot = (s: TTest["status"]) => {
    const map = { idle: "bg-gray-700", running: "bg-amber-500 animate-pulse", pass: "bg-emerald-500", fail: "bg-[var(--danger)]", error: "bg-[var(--danger)]", stopped: "bg-gray-500" };
    return <span className={`inline-block w-1.5 h-1.5 rounded-full flex-shrink-0 ${map[s]}`} />;
};


// ─── File type helpers ────────────────────────────────────────────────────────

// ─── Group header ─────────────────────────────────────────────────────────────

const GroupHeader = ({ label, open, onToggle, action }: {
    label: string; open: boolean; onToggle: () => void; action?: React.ReactNode
}) => (
    <div
        className="sidebar-section-heading w-full flex items-center gap-2 select-none"
    >
        <button onClick={onToggle} aria-expanded={open} className="flex flex-1 items-center gap-1.5 text-left">
            {open ? <ChevronDown className="w-3 h-3" /> : <ChevronRight className="w-3 h-3" />}
            {label}
        </button>
        {action && <span className="ml-auto" onClick={e => e.stopPropagation()}>{action}</span>}
    </div>
);

// ─── File row ─────────────────────────────────────────────────────────────────

// ─── Explorer tab ─────────────────────────────────────────────────────────────

const ExplorerTab = ({
    projectPath, protectedPaths, generatedFiles, onOpenTab, saveProject, openProject, onOpenGraph, clearGraph,
}: Pick<Props, "projectPath" | "protectedPaths" | "generatedFiles" | "onOpenTab" | "saveProject" | "openProject" | "onOpenGraph" | "clearGraph">) => {
    const projectFileName = projectPath?.replaceAll("\\", "/").split("/").pop() ?? "Unsaved project";
    const refreshToken = generatedFiles.map(file => `${file.fileName}:${file.fileContent.length}`).join("|");
    const confirmClear = () => {
        if (window.confirm("Clear the current graph? Unsaved changes will be lost.")) clearGraph();
    };

    return (
        <div className="flex h-full min-h-0 flex-col">
            <div className="flex items-center gap-1 border-b border-border px-2 py-2" aria-label="Project actions">
                <button onClick={saveProject} title="Save project (Ctrl/Cmd+S)" className="flex items-center gap-1.5 rounded px-2 py-1.5 text-xs text-gray-400 hover:bg-cyan/10 hover:text-cyan">
                    <Save className="h-3.5 w-3.5" /> Save
                </button>
                <button onClick={openProject} title="Open project" className="flex items-center gap-1.5 rounded px-2 py-1.5 text-xs text-gray-400 hover:bg-cyan/10 hover:text-cyan">
                    <FolderOpen className="h-3.5 w-3.5" /> Open
                </button>
                <button onClick={confirmClear} title="Clear graph" className="ml-auto rounded p-1.5 text-gray-500 hover:bg-red-500/10 hover:text-red-400" aria-label="Clear graph">
                    <Trash2 className="h-3.5 w-3.5" />
                </button>
            </div>
            <div className="border-b border-border px-3 py-2">
                <p className="truncate text-xs font-medium text-gray-300" title={projectPath ?? "Unsaved project"}>{projectFileName}</p>
                <p className="mt-0.5 truncate font-mono text-[10px] text-gray-600" title={projectPath ?? undefined}>
                    {projectPath ?? "Save to create a .flow project"}
                </p>
            </div>
            <ProjectFiles projectPath={projectPath} protectedPaths={protectedPaths} onOpenTab={onOpenTab} onOpenGraph={onOpenGraph} refreshToken={refreshToken} />
        </div>
    );
};

// ─── Sim tab ──────────────────────────────────────────────────────────────────

const SimTab = (props: Pick<Props,
    "playback" | "toggleWaveform" | "vectorSets" | "setVectorSets" | "vectorsOpen" | "signalUnits" | "setSignalUnits" | "projectPath" | "activeTab" | "onRemoveTest" |
    "workspace" | "edgeView" | "beforeEdge" | "simClock" | "simSignals" | "simInterpreted" | "inputSignals" |
    "isSimulating" | "tick" | "resetSim" | "setInput" |
    "runBatch" | "batchResult" | "isBatchRunning" | "onOpenTab" |
    "tests" | "setTests" | "runTest" | "vectorInputs" | "setVectorInputs" |
    "subsystemPrefix" | "probeManifest" | "selectedProbeIds" | "setSelectedProbeIds"
>) => {
    const { simClock, simSignals, simInterpreted, inputSignals, isSimulating, tick, resetSim, setInput, runBatch, batchResult, isBatchRunning, onOpenTab, tests, setTests, runTest, vectorInputs, setVectorInputs, subsystemPrefix, probeManifest, selectedProbeIds, setSelectedProbeIds } = props;
    const [testsOpen, setTestsOpen] = useState(true);
    const [tickN, setTickN] = useState("10");
    const [captureVcd, setCaptureVcd] = useState(false);
    const [signalSearch, setSignalSearch] = useState("");
    const [isStepping, setIsStepping] = useState(false);
    const busy = isSimulating || isBatchRunning || isStepping;

    const visibleSignals = simSignals && visibleSignalsAt(simSignals, probeManifest, subsystemPrefix);
    const visibleInterpreted = simInterpreted && visibleSignalsAt(simInterpreted, probeManifest, subsystemPrefix);
    const {playback} = props;
    const recordedIndex = playback?.index ?? null;
    const recorded = playback !== null && recordedIndex !== null;

    const {signalUnits,setSignalUnits,vectorsOpen,edgeView}=props;
    React.useEffect(()=>{
        if (!vectorsOpen && edgeView?.showCaptured) edgeView.setShowCaptured(false);
    },[vectorsOpen,edgeView]);
    const compiled = React.useMemo(()=>compileStimulus(inputSignals, vectorInputs, signalUnits),
        [inputSignals,vectorInputs,signalUnits]);
    const vectorLen = vectorLength(compiled.vectors);
    const hasVector = vectorLen > 0;
    const vectorErrors = Object.keys(compiled.errors).length > 0;
    const flushAtIndex = (index:number) => {
        for (const signal of inputSignals.flatMap(physicalInputNames))
            setInput(signal,sampleAt(compiled.vectors[signal],index));
    };

    const handleTick = async (n: number) => {
        setIsStepping(true);
        try {
            const inputVectors = Object.fromEntries(inputSignals.flatMap(physicalInputNames).map(name =>
                [name, Array.from({length: n}, (_, i) => sampleAt(compiled.vectors[name], simClock + i))]));
            await tick(n, {inputVectors});
        } finally {
            setIsStepping(false);
        }
    };

    const loadInputs = async () => {
        setIsStepping(true);
        try {
            flushAtIndex(simClock);
            await tick(0);
        } finally {
            setIsStepping(false);
        }
    };

    const handleReset = () => {
        resetSim();
    };

    const handleResetEdge = async () => {
        flushAtIndex(simClock);
        await tick(1, {reset: true});
    };

    const addTest = (fromVectors=false) => {
        let script:string;
        try { script=experimentStarter(inputSignals,fromVectors ? compiled.vectors : undefined); }
        catch(error) {emitter.emit("toast",{type:"error",message:String(error)}); return;}
        const t: TTest = {
            id: crypto.randomUUID(),
            name: `script_${tests.length + 1}`,
            script,
            status: "idle", clocks: null, errorMsg: null, metadata: null, plots: null, quiet: false,
        };
        setTests(prev => [...prev, t]);
        onOpenTab({ id: t.id, kind: "test", label: t.name + ".py", test: t });
    };

    const openTest = (t: TTest) =>
        onOpenTab({ id: t.id, kind: "test", label: t.name + ".py", test: t });

    const plotIds = selectedProbeIds.length ? selectedProbeIds :
        (batchResult?.probeManifest ?? []).filter(p=>p.direction==="input" && p.nodePath.length===1).map(p=>p.id);
    const plotSignals = () => {
        if (!batchResult) return;
        try {
            const plot = plotCapturedProbes(batchResult,plotIds,signalUnits ? "signal" : "raw");
            onOpenTab({id:"capture-plot-"+crypto.randomUUID(),kind:"plot",label:"Signal plot",plots:[plot],testName:"Hardware capture"});
        } catch (error) {emitter.emit("toast",{type:"error",message:String(error)});}
    };

    const runVector = () => runBatch(compiled.vectors, {vcd: captureVcd});

    // Stop Ctrl+C / Ctrl+V / Ctrl+Z etc. from reaching ReactFlow's document-level
    // keyboard handlers while the user is typing in any SIM pane input field.
    const stopKeys = (e: React.KeyboardEvent) => e.stopPropagation();

    return (
        <div className="dsp-sim-panel flex flex-col h-full min-h-0 overflow-y-auto custom-scrollbar"
            onKeyDown={stopKeys} onKeyUp={stopKeys}>
            {props.workspace === "testbench" && !vectorsOpen && <>
            <GroupHeader
                label="Scripts"
                open={testsOpen}
                onToggle={() => setTestsOpen(o => !o)}
                action={
                    <button onClick={()=>addTest()} className="rounded border border-border bg-[var(--sidebar)] px-2 py-1 text-xs text-cyan hover:bg-[var(--sidebar-hover)]">New script</button>
                }
            />
            {testsOpen && tests.map(t => (
                <div key={t.id} data-selected={props.activeTab===t.id}
                    className="sidebar-row w-full flex items-center gap-2 pl-3 pr-2 py-1 text-xs text-left transition-colors"
                >
                    <button onClick={() => openTest(t)} aria-current={props.activeTab===t.id ? 'page' : undefined} className="flex flex-1 min-w-0 items-center gap-2 text-left">
                    {statusDot(t.status)}
                    <FlaskConical className="w-3.5 h-3.5 text-[var(--muted)] flex-shrink-0" />
                    <span className="truncate flex-1">{t.name}.py</span>
                    {t.status!=='idle' && <span className={t.status==='fail' || t.status==='error' ? 'text-xs test-failure' : 'text-xs font-normal text-[var(--muted)]'}>{scriptOutcome(t.status).label}</span>}
                    </button>
                    <button
                        onClick={e => { e.stopPropagation(); props.onRemoveTest(t.id); }}
                        disabled={t.status === "running"}
                        className="p-1 text-gray-700 hover:text-red-400 transition-colors"
                        title="Remove script"
                    >
                        <X className="w-3 h-3" />
                    </button>
                </div>
            ))}
            {testsOpen && tests.length === 0 && (
                <div className="px-5 py-1.5 text-xs text-gray-500 italic border-b border-border/20">Create a script with your graph inputs and output plots.</div>
            )}

            </>}
            <section data-testid="manual-simulation" hidden={!vectorsOpen} className="vector-panel text-xs">
                <div className="vector-toolbar sticky top-0 z-10 border-b border-border bg-[var(--sidebar)]">
                    <div className="vector-clock">
                        <div role="status" aria-label="Vector position">
                            {recorded ? <>
                                <strong>Clock {(playback.batch.firstSample ?? 0) + recordedIndex + 1}</strong>
                                <span>Recorded</span>
                            </> : <>
                            <strong>{props.beforeEdge ? "Before edge " + (simClock + 1) : "Clock " + simClock}</strong>
                            <span>{edgeView?.showCaptured ? "Captured values" : vectorErrors ? "Check inputs" : !hasVector ? "Zero inputs" :
                                simClock>=vectorLen ? "Holding last values" : (props.beforeEdge ? "Loaded " : "Next ")+(simClock+1)+" of "+vectorLen}</span>
                            </>}
                        </div>
                        <button onClick={handleReset} disabled={busy} className="vector-restart"
                            aria-label="Restart" title="Clear hardware state and restart at sample 1">
                            <RotateCcw size={14} aria-hidden="true"/><span className="vector-detail">Restart</span>
                        </button>
                    </div>
                    <div className="vector-grid vector-actions">
                        {recorded ?
                            <button className="primary" disabled={busy || recordedIndex + 1 >= playback.batch.clocks}
                                title="Show the next recorded clock" onClick={()=>playback.seek(recordedIndex + 1)}>
                                Next<span className="vector-detail"> clock</span>
                            </button> :
                        <button className="primary" aria-label="Step 1 clock" title="Show the next sample before the rising edge and advance one clock"
                            onClick={()=>handleTick(1)} disabled={busy || vectorErrors}>Step<span className="vector-detail"> 1 clock</span></button>}
                        <button onClick={runVector} disabled={busy || !hasVector || vectorErrors} title="Run all samples from the initial state and open waveforms"
                            aria-label={isBatchRunning ? 'Running…' : 'Run vector'}>
                            {isBatchRunning ? "Running…" : <>Run<span className="vector-detail"> vector</span></>}</button>
                        <button onClick={plotSignals} disabled={!batchResult || !plotIds.length} aria-label={selectedProbeIds.length ? "Plot probes" : "Plot outputs"}>
                            Plot<span className="vector-detail">{selectedProbeIds.length ? " probes" : " outputs"}</span></button>
                        <button onClick={props.toggleWaveform} aria-pressed={!!playback} disabled={!batchResult}>Waveform</button>
                    </div>
                </div>
                <div className="p-3 flex flex-col gap-3">
                    <VectorSets sets={props.vectorSets} setSets={props.setVectorSets} busy={busy} valid={hasVector && !vectorErrors}
                        inputs={Object.fromEntries(inputSignals.map(s=>[s.signalName,vectorInputs[s.signalName] ?? ""]))}
                        signalUnits={signalUnits} load={set=>{handleReset();setVectorInputs({...set.inputs});setSignalUnits(set.signalUnits);}}/>
                    <label className="vector-grid vector-units items-center">Units
                        <select aria-label="Stimulus units" value={signalUnits ? "signal" : "raw"} disabled={busy}
                            onChange={event=>{setSignalUnits(event.target.value==="signal");handleReset();}}
                            className="rounded border border-border bg-[var(--surface)] p-1">
                            <option value="raw">Raw integers</option>
                            <option value="signal">Signal values</option>
                        </select>
                    </label>

                {inputSignals.length === 0 && (
                    <div className="text-[8px] text-gray-700 italic">No input ports to drive</div>
                )}
                {inputSignals.map(sig => {
                    const raw = vectorInputs[sig.signalName] ?? "";
                    const count = raw.trim() ? compiled.lengths[sig.signalName] : null;
                    const error = compiled.errors[sig.signalName];
                    return (
                        <div key={sig.signalName} className="flex flex-col gap-0.5">
                            <div className="flex items-center justify-between">
                                <span className="text-xs font-mono text-[var(--text)] truncate">{sig.label}</span>
                                {count !== null && (
                                    <span className="text-xs text-[var(--muted)]">{count} {count===1?"sample":"samples"}</span>
                                )}
                            </div>
                            <input
                                type="text"
                                aria-label={`Stimulus vector for ${sig.label}`}
                                aria-invalid={!!error}
                                disabled={busy}
                                value={raw}
                                onChange={e => setVectorInputs(p => ({ ...p, [sig.signalName]: e.target.value }))}
                                placeholder={sig.imaginarySignalName ? "1+2j, 3-4j" : "0, 1, 2, 3"}
                                className="w-full text-xs font-mono border rounded px-2 py-1.5 focus:outline-none placeholder:text-gray-700 bg-black/40 border-border text-gray-200 focus:border-cyan/50"
                                spellCheck={false}
                            />
                            {!error && !recorded && <span className="text-xs text-[var(--muted)]">
                                {count && simClock>=count ? "Held raw value " : "Next raw value "}
                                <strong className="text-[var(--text)] break-all">{sampleText(sig,compiled.vectors,simClock)}</strong>
                            </span>}
                            {error && <p role="alert" className="text-xs text-red-400">{error}</p>}
                        </div>
                    );
                })}
                    <button disabled={!hasVector || vectorErrors || busy} aria-label="Create Python testbench" onClick={()=>addTest(true)}>Create<span className="vector-detail"> Python</span> testbench</button>
                    <details>
                        <summary className="cursor-pointer text-cyan">Input examples and units</summary>
                        <p className="text-[var(--muted)]" data-testid="simulation-sampling-order">Load inputs previews the next sample before the rising edge. Step shows the new input with the previous register values, then advances the hardware once. After edge shows what the registers captured. Run vector starts from clock 0. Blank inputs use zero. Short vectors hold their last value.</p>
                        <p className="mt-2">Try 0, 1, 2 or 1:8 or linspace(0,70,8). For complex inputs use 1+2j, 3-4j.</p>
                        <p className="mt-2">Signal values scale by the fractional bits and round ties to even. In Q1.15, 0.5 becomes raw 16384. Changing units restarts the clock.</p>
                    </details>
                    <details onToggle={event=>{
                        if (!event.currentTarget.open) edgeView?.setShowCaptured(false);
                    }}>
                        <summary className="cursor-pointer text-cyan">Clock controls and VCD</summary>
                        <fieldset disabled={!!recorded} className="min-w-0">
                        {edgeView && <label className="mt-2 flex items-start gap-2">
                            <input type="checkbox" className="mt-0.5" checked={edgeView.showCaptured} disabled={busy}
                                aria-label="Inspect registered values" onChange={e=>edgeView.setShowCaptured(e.target.checked)}/>
                            <span>Inspect registered values
                                <span className="block text-[var(--muted)]">Show what the registers captured on this clock. The next step returns to normal.</span>
                            </span>
                        </label>}
                        <div className="vector-grid vector-advanced mt-2">
                            <button disabled={busy || vectorErrors} onClick={loadInputs} title="Apply the next sample without advancing the clock">Load inputs</button>
                            <button onClick={handleResetEdge} disabled={busy || vectorErrors} title="Assert synchronous reset for one clock edge">Reset edge</button>
                            <input type="number" min="1" max="1000" aria-label="Number of clocks to step" value={tickN} disabled={busy}
                                onChange={e=>setTickN(e.target.value)} className="min-w-0 p-1 rounded bg-[var(--surface)] border border-border"/>
                            <button disabled={busy || vectorErrors || !Number.isInteger(+tickN) || +tickN<1 || +tickN>1000} onClick={()=>handleTick(+tickN)}>Step clocks</button>
                        </div>
                        </fieldset>
                        <div className="vector-grid mt-2">
                            <label className="col-span-full"><input type="checkbox" checked={captureVcd} onChange={e=>setCaptureVcd(e.target.checked)}/> Record VCD on Run vector</label>
                            {batchResult?.vcd && <button className="col-span-full" onClick={()=>downloadFile("flow-simulation.vcd",batchResult.vcd!.content)}>Download VCD</button>}
                        </div>
                    </details>
                </div>
            <div className="px-3 py-2">
                <input type="search" aria-label="Filter signals and probes" placeholder="Find a signal or probe…"
                    value={signalSearch} onChange={event => setSignalSearch(event.target.value)}
                    className="w-full rounded border border-border bg-black/30 px-2 py-2 text-xs text-gray-200" />
            </div>

            {/* Signal watch */}
            {visibleSignals && (
                <>
                    <SectionHeader label={subsystemPrefix ? `Signal Watch  ·  ${subsystemPrefix.slice(0, -1)}` : "Signal Watch"} />
                    <div className="px-3 py-1.5 flex flex-col gap-0.5">
                        {Object.entries(visibleSignals).filter(([name]) => name.toLowerCase().includes(signalSearch.toLowerCase())).map(([name, val]) => {
                            const q = visibleInterpreted?.[name];
                            return (
                                <div key={name} className="flex items-center gap-2 py-0.5 border-b border-border/30 last:border-0">
                                    <span title={name} className="flex-1 text-[8px] font-mono text-gray-500 truncate">{name}</span>
                                    <span className="text-[9px] font-mono text-gray-200">{val}</span>
                                    {q !== undefined && (
                                        <span className="text-[8px] font-mono text-amber-400">{q.toFixed(4)}</span>
                                    )}
                                </div>
                            );
                        })}
                    </div>
                </>
            )}

            {probeManifest.length > 0 && (
                <>
                    <SectionHeader label={`Probes  ·  ${selectedProbeIds.length || "all"}`}>
                        {selectedProbeIds.length > 0 && (
                            <button
                                disabled={busy} onClick={() => setSelectedProbeIds([])}
                                className="text-[8px] font-mono text-gray-600 hover:text-cyan"
                            >All</button>
                        )}
                    </SectionHeader>
                    <div className="px-3 py-1.5 flex flex-col gap-0.5 max-h-36 overflow-y-auto custom-scrollbar">
                        <p className="text-[11px] text-gray-400">Steps retain all wires. Select probes to plot them and limit the next vector recording.</p>
                        {probeManifest.filter(entry => `${entry.displayName ?? ''} ${entry.runtimeName}`.toLowerCase().includes(signalSearch.toLowerCase()) && (!subsystemPrefix || entry.runtimeName.startsWith(subsystemPrefix))).map(entry => {
                            const selected = selectedProbeIds.includes(entry.id);
                            return (
                                <label key={entry.id} className="flex items-center gap-2 py-0.5 text-[8px] font-mono text-gray-500 cursor-pointer hover:text-gray-300">
                                    <input
                                        type="checkbox"
                                        checked={selected}
                                        disabled={busy}
                                        onChange={() => setSelectedProbeIds(current =>
                                            current.includes(entry.id)
                                                ? current.filter(id => id !== entry.id)
                                                : [...current, entry.id]
                                        )}
                                        className="accent-cyan"
                                    />
                                    <span className="truncate" title={`${entry.runtimeName}\n${entry.id}`}>{entry.displayName ?? entry.runtimeName}</span>
                                </label>
                            );
                        })}
                    </div>
                </>
            )}

            </section>
        </div>
    );
};

// ─── LeftPanel ────────────────────────────────────────────────────────────────

const LeftPanel = (props: Props) => {
    const { open, setOpen } = props;
    const explorer = props.workspace === 'graph' && !props.vectorsOpen;
    const heading = props.vectorsOpen ? 'Input vectors' : props.workspace === 'results' ? 'Results'
        : explorer ? 'Explorer' : 'Testbench';

    return (
        <div aria-label="Project sidebar" className="workspace-sidebar flex-shrink-0 flex flex-col border-r border-border" style={{ display: open ? "flex" : "none", width: props.vectorsOpen ? 310 : 248, minWidth: 210, maxWidth: "45vw", resize: "horizontal", overflow: "auto" }}
            onKeyDown={e => e.stopPropagation()} onKeyUp={e => e.stopPropagation()}>
            {/* Tab bar + collapse */}
            <div className="flex items-center flex-shrink-0 border-b border-border">
                <div className="flex flex-1">
                    <span className="sidebar-section-heading flex-1">{heading}</span>
                </div>
                <button
                    onClick={() => setOpen(false)}
                    className="px-2 text-gray-700 hover:text-gray-400 transition-colors flex-shrink-0"
                    title="Collapse"
                >
                    <ChevronLeft className="w-3 h-3" />
                </button>
            </div>

            {/* Content */}
            <div className="flex-1 min-h-0 overflow-y-auto">
                {props.workspace === 'results' && <>
                    <button className="sidebar-row w-full px-3 text-left text-cyan" onClick={()=>props.showResult('')}>Test summary</button>
                    {props.batchResult && <button className="sidebar-row w-full px-3 text-left" onClick={props.toggleWaveform}>
                        Vector waveform · {props.batchResult.clocks} samples</button>}
                    <div className="sidebar-section-heading">Tests ({props.tests.length})</div>
                    {props.tests.map(test=><button key={test.id} className="sidebar-row flex w-full items-center gap-2 px-3 text-left" onClick={()=>props.showResult(test.id)}>
                        <FlaskConical size={14}/><span className="truncate">{test.name}</span>
                    </button>)}
                </>}
                {explorer && (
                    <ExplorerTab
                        protectedPaths={props.protectedPaths}
                        projectPath={props.projectPath}
                        generatedFiles={props.generatedFiles}
                        onOpenTab={props.onOpenTab}
                        saveProject={props.saveProject}
                        openProject={props.openProject}
                        onOpenGraph={props.onOpenGraph}
                        clearGraph={props.clearGraph}
                    />
                )}
                <div className="h-full" style={{display: (props.vectorsOpen || props.workspace === "testbench") ? "block" : "none"}}>
                    <SimTab workspace={props.workspace} playback={props.playback} toggleWaveform={props.toggleWaveform}
                        onRemoveTest={props.onRemoveTest}
                        activeTab={props.activeTab}
                        projectPath={props.projectPath}
                        vectorsOpen={props.vectorsOpen} signalUnits={props.signalUnits} setSignalUnits={props.setSignalUnits}
                        edgeView={props.edgeView}
                        beforeEdge={props.beforeEdge}
                        simClock={props.simClock}
                        simSignals={props.simSignals}
                        simInterpreted={props.simInterpreted}
                        inputSignals={props.inputSignals}
                        isSimulating={props.isSimulating}
                        tick={props.tick}
                        resetSim={props.resetSim}
                        setInput={props.setInput}
                        runBatch={props.runBatch}
                        batchResult={props.batchResult}
                        isBatchRunning={props.isBatchRunning}
                        onOpenTab={props.onOpenTab}
                        tests={props.tests}
                        setTests={props.setTests}
                        runTest={props.runTest}
                        vectorSets={props.vectorSets} setVectorSets={props.setVectorSets}
                        vectorInputs={props.vectorInputs}
                        setVectorInputs={props.setVectorInputs}
                        subsystemPrefix={props.subsystemPrefix}
                        probeManifest={props.probeManifest}
                        selectedProbeIds={props.selectedProbeIds}
                        setSelectedProbeIds={props.setSelectedProbeIds}
                    />
                </div>
            </div>
        </div>
    );
};

export default LeftPanel;
