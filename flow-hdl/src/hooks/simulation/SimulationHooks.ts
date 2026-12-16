import {useCallback, useEffect, useRef, useState} from "react";
import {Edge} from "reactflow";
import {TReactFlowNode} from "../../types/TReactFlowNode.ts";
import {getFlowGraphJson} from "../../lib/ModuleGeneration.ts";
import {emitter} from "../../events/Emitter.ts";
import {deriveSimulationInputs, physicalInputNames} from "../../lib/SimulationInputs.ts";
export {signalName, sanitizeIdentifier} from "../../lib/SignalNames.ts";
import {apiDiagnostics, formatApiError} from "../../lib/ApiDiagnostics.ts";
import {API_BASE} from "../../lib/ApiBase.ts";
import {isExperimentScript} from "../../lib/ExperimentScript.ts";
import {validatePlot} from "../../lib/NativePlots.ts";
import {parseScriptCaptures, type ScriptCapture} from "../../lib/ScriptCapture.ts";
import {scriptRunFiles} from "../../lib/ScriptRunFiles.ts";

export type TSimSignals = Record<string, number>;
export type TSimulationSessionState = {
    format: "flow-sim-state";
    version: 1;
    values: Record<string, number>;
} | {
    format: "flow-sim-state";
    version: 2;
    designRevision: string;
    values: Record<string, string>;
    memories: Record<string, string[]>;
};
export type TSimulationPhase = "pre_edge" | "post_edge";
export type TSimulationStep = {
    clock: number;
    phase: TSimulationPhase;
    signals: TSimSignals;
    interpreted?: Record<string, number>;
    probeValues?: Record<string, number>;
};
export type TProbeManifestEntry = {
    id: string;
    runtimeName: string;
    displayName?: string;
    aliasName?: string;
    nodePath: string[];
    nodeId: string;
    portId: string;
    direction: "input" | "output";
    physicalHandle: string;
    component: "re" | "im" | null;
    lane: number | null;
    signal?: import("../../interfaces/SignalType.ts").SignalDescriptor;
};
export type TBatchResult = {
    clocks: number;
    signals: Record<string, number[]>;
    interpreted?: Record<string, number[]>;
    sequential?: boolean;
    traceFormatVersion?: number;
    samplePhase?: TSimulationPhase;
    probeManifest?: TProbeManifestEntry[];
    probeValues?: Record<string, number[]>;
    vcd?: {format: "vcd"; content: string};
};
export type TTestResult = {
    runFiles?: Record<string, string>;
    failureKind?: "assertion" | "execution";
    captures?: ScriptCapture[];
    console?: string;
    pass: boolean;
    clocks: number;
    signals: Record<string, number[]>;
    metadata: Record<string, unknown> | null;
    plots: import("../../types/TPlot.ts").TPlot[] | null;
    error: string | null;
};

export const simulationHooks = (
    nodes: TReactFlowNode[],
    edges: Edge[],
    moduleName: string,
    selectedProbeIds: string[],
    setSelectedProbeIds: React.Dispatch<React.SetStateAction<string[]>>,
) => {
    const [simActive, setSimActive] = useState(false);
    const [beforeEdge, setBeforeEdge] = useState(false);
    const [simClock, setSimClock] = useState(0);
    const [sample, setSample] = useState<TSimulationStep | null>(null);
    const [captured, setCaptured] = useState<TSimulationStep | null>(null);
    const [showCaptured, setShowCaptured] = useState(false);
    const displayed = showCaptured && captured ? captured : sample;
    const [simHistory, setSimHistory] = useState<TSimulationStep[]>([]);
    const [simInputs, setSimInputs] = useState<Record<string, number>>({});
    const [simState, setSimState] = useState<TSimulationSessionState | null>(null);
    const [isSimulating, setIsSimulating] = useState(false);
    const [probeManifest, setProbeManifest] = useState<TProbeManifestEntry[]>([]);

    // Refs so tick() always reads the latest inputs/state/clock even if the callback
    // hasn't been recreated yet (React 18 batched re-renders, onBlur+onClick timing).
    // simInputsRef is kept in sync by setInput() (synchronous, before re-render).
    // Successful ticks update refs before resolving, allowing sequential vector steps
    // even when React has not committed the corresponding state update yet.
    const session = useRef(0);
    const simInputsRef = useRef(simInputs);
    const simStateRef = useRef(simState);
    const simClockRef = useRef(simClock);
    const simHistoryRef = useRef(simHistory);
    simStateRef.current = simState;
    simClockRef.current = simClock;
    simHistoryRef.current = simHistory;
    const [batchResult, setBatchResult] = useState<TBatchResult | null>(null);
    const [isBatchRunning, setIsBatchRunning] = useState(false);

    const deriveInputSignals = (edgesSnapshot: Edge[]) => deriveSimulationInputs(nodes, edgesSnapshot);

    // inputSignals for the UI — derived from live edges (for labels/display only)
    const inputSignals = deriveInputSignals(edges);

    // Initialize simInputs with 0 for every input signal whenever the circuit changes.
    // This ensures tick() always sends valid inputs even if the user never blurs a field.
    useEffect(() => {
        const defaults: Record<string, number> = {};
        for (const sig of inputSignals.flatMap(physicalInputNames)) {
            defaults[sig] = simInputsRef.current[sig] ?? 0;
        }
        simInputsRef.current = defaults;
        setSimInputs(defaults);
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [nodes, edges]);

    const tick = useCallback(async (
        clocks = 1,
        controls: {reset?: boolean} = {},
    ): Promise<TBatchResult | null> => {
        const moduleConfig = getFlowGraphJson(moduleName, nodes, edges);
        const ticket = session.current;
        setIsSimulating(true);

        // Read via refs to avoid stale closure.
        const currentInputs = simInputsRef.current;
        const currentState = simStateRef.current;
        const currentClock = simClockRef.current;

        try {
            const body = {
                module: moduleConfig,
                inputs: currentInputs,
                ...(currentState ? {sessionState: currentState} : {}),
                clocks,
                reset: controls.reset === true,
                ...(selectedProbeIds.length > 0 ? {probes: selectedProbeIds} : {}),
            };

            const response = await fetch(`${API_BASE}/api/simulate/amaranth`, {
                method: "POST",
                headers: {"Content-Type": "application/json"},
                body: JSON.stringify(body),
            });

            const result = await response.json();
            if (ticket !== session.current) return null;
            if (!response.ok || !result.success) {
                emitter.emit("compiler_diagnostics", apiDiagnostics(result));
                if (Array.isArray(result.unknownProbes)) {
                    const unknown = new Set<string>(result.unknownProbes);
                    setSelectedProbeIds(current => current.filter(id => !unknown.has(id)));
                }
                throw new Error(formatApiError(result, response.status));
            }
            emitter.emit("compiler_diagnostics", []);
            const responseManifest: TProbeManifestEntry[] = result.probeManifest ?? [];
            setProbeManifest(responseManifest);

            // Settle-only inspection displays actual HDL values without consuming
            // an edge or appending a fabricated sample to the post-edge trace.
            if (clocks === 0) {
                const initial = result.steps.find((step: TSimulationStep) => step.phase === "pre_edge");
                if (!initial) throw new Error("Simulation response contained no pre-edge sample");
                simStateRef.current = result.sessionState ?? null;
                setSimState(result.sessionState ?? null);
                setBeforeEdge(true);
                setSample(initial);
                setCaptured(null);
                setShowCaptured(false);
                setSimActive(true);
                return {clocks: 0, signals: {}};
            }

            // All graph signals come from the same settled hardware snapshot.
            // The backend advances state once, even when displaying the pre-edge sample.
            const steps: TSimulationStep[] = result.steps;
            const initial = steps.find(step => step.phase === "pre_edge");
            const after = steps.filter(step => step.phase === "post_edge");
            if (!initial || after.length !== clocks) throw new Error("Incomplete clock capture");
            // For held inputs the previous post-edge state is also the next sample.
            const samples = [initial, ...after.slice(0,-1)];
            const postEdgeStep = after[after.length - 1];
            const newClock = currentClock + clocks;
            simClockRef.current = newClock;
            simStateRef.current = result.sessionState ?? null;
            setBeforeEdge(false);
            setSimClock(newClock);
            setSample(samples[samples.length - 1]);
            setCaptured(result.sequential ? postEdgeStep : null);
            setShowCaptured(false);
            setSimState(result.sessionState ?? null);

            // Accumulate input samples into history, then build a rolling batchResult
            // so the waveform tab stays live as the user ticks through.
            const newSteps = selectedProbeIds.length === 0
                ? samples
                : samples.map(step => ({
                    ...step,
                    signals: Object.fromEntries(responseManifest
                        .filter(entry => selectedProbeIds.includes(entry.id))
                        .map(entry => [entry.runtimeName, step.probeValues?.[entry.id] ?? 0])),
                }));
            const allHistory = [...simHistoryRef.current, ...newSteps];
            simHistoryRef.current = allHistory;
            setSimHistory(allHistory);
            setSimActive(true);

            let newBatchResult: TBatchResult | null = null;
            if (allHistory.length > 0) {
                const sigNames = Object.keys(allHistory[0].signals);
                const sigs: Record<string, number[]> = {};
                const interp: Record<string, number[]> = {};
                for (const name of sigNames) {
                    sigs[name] = allHistory.map(s => s.signals[name] ?? 0);
                    const interpVals = allHistory.map(s => s.interpreted?.[name]);
                    if (interpVals.some(v => v !== undefined)) {
                        interp[name] = interpVals.map(v => v ?? 0);
                    }
                }
                newBatchResult = {
                    clocks: allHistory.length,
                    probeManifest: result.probeManifest,
                    signals: sigs,
                    interpreted: Object.keys(interp).length > 0 ? interp : undefined,
                    sequential: result.sequential ?? true,
                    traceFormatVersion: result.traceFormatVersion,
                    samplePhase: "pre_edge",
                };
                setBatchResult(newBatchResult);
            }
            return newBatchResult;

        } catch (err: any) {
            emitter.emit("toast", {message: `Simulation error: ${err?.message ?? err}`, type: "error"});
            return null;
        } finally {
            setIsSimulating(false);
        }
    }, [nodes, edges, moduleName, selectedProbeIds]);

    const resetSim = useCallback(() => {
        session.current++;
        simClockRef.current = 0;
        setSimActive(false);
        setBeforeEdge(false);
        setSimClock(0);
        setSample(null);
        setCaptured(null);
        setShowCaptured(false);
        simStateRef.current = null;
        setSimState(null);
        simHistoryRef.current = [];
        setSimHistory([]);
        setProbeManifest([]);
        setBatchResult(null);
    }, []);

    const setInput = useCallback((sigName: string, value: number) => {
        const next = {...simInputsRef.current, [sigName]: value};
        simInputsRef.current = next;  // update immediately so tick() sees the value even before re-render
        setSimInputs(next);
    }, []);

    const runTestbench = useCallback(async (script: string): Promise<{ inputs: Record<string, number[]>; expected: Record<string, number[]> | null } | null> => {
        try {
            const response = await fetch(`${API_BASE}/api/simulate/testbench`, {
                method: "POST",
                headers: {"Content-Type": "application/json"},
                body: JSON.stringify({script}),
            });
            const result = await response.json();
            if (!response.ok || !result.success) {
                throw new Error(formatApiError(result, response.status));
            }
            return { inputs: result.inputs as Record<string, number[]>, expected: result.expected ?? null };
        } catch (err: any) {
            emitter.emit("toast", {message: `Testbench error: ${err?.message ?? err}`, type: "error"});
            return null;
        }
    }, []);

    const runTest = useCallback(async (script: string, trusted = false): Promise<TTestResult | null> => {
        const moduleConfig = getFlowGraphJson(moduleName, nodes, edges);
        const experiment = isExperimentScript(script);
        try {
            const response = await fetch(`${API_BASE}/api/scripts/run`, {
                method: "POST",
                headers: {"Content-Type": "application/json"},
                body: JSON.stringify({script, module: moduleConfig, trusted, legacy: !experiment}),
            });
            const result = await response.json();
            if (!response.ok || !result.success) {
                emitter.emit("compiler_diagnostics", apiDiagnostics(result));
                throw new Error(formatApiError(result, response.status));
            }
            emitter.emit("compiler_diagnostics", []);
            return {
                runFiles: scriptRunFiles(script, moduleConfig, result),
                console: result.console,
                failureKind: result.failureKind,
                captures: experiment ? parseScriptCaptures(result.captures ?? []) : undefined,
                pass: result.pass,
                clocks: result.clocks,
                signals: result.signals,
                metadata: result.metadata ?? null,
                plots: result.plots?.map(validatePlot) ?? null,
                error: result.error ?? null,
            };
        } catch (err: any) {
            const error = err?.message ?? String(err);
            emitter.emit("toast", {message: `Script error: ${error}`, type: "error"});
            const failed = {pass:false, failureKind:"execution" as const, clocks:0, signals:{}, metadata:null, plots:null, error};
            return {...failed,runFiles:scriptRunFiles(script,moduleConfig,failed)};
        }
    }, [nodes, edges, moduleName]);

    const runBatch = useCallback(async (
        inputVectors: Record<string, number[]>,
        options: {vcd?: boolean} = {},
    ): Promise<TBatchResult | null> => {
        const moduleConfig = getFlowGraphJson(moduleName, nodes, edges);
        const ticket = session.current;
        setIsBatchRunning(true);
        setBatchResult(null);
        try {
            // Remap inputVectors keys: caller used live-edges signal names; backend needs
            // frozen-edges names (same snapshot as moduleConfig). Remap by position.
            const frozenEdges = moduleConfig.graph.edges;
            const frozenSigs = deriveInputSignals(frozenEdges).flatMap(physicalInputNames);
            const liveSigs = deriveInputSignals(edges).flatMap(physicalInputNames);
            const remapped: Record<string, number[]> = {};
            frozenSigs.forEach((frozenKey, i) => {
                const liveKey = liveSigs[i];
                const vec = inputVectors[liveKey] ?? inputVectors[frozenKey];
                if (vec !== undefined) remapped[frozenKey] = vec;
            });

            const response = await fetch(`${API_BASE}/api/simulate/batch`, {
                method: "POST",
                headers: {"Content-Type": "application/json"},
                body: JSON.stringify({
                    module: moduleConfig,
                    inputs: remapped,
                    samplePhase: "pre_edge",
                    vcd: options.vcd === true,
                    ...(selectedProbeIds.length > 0 ? {probes: selectedProbeIds} : {}),
                }),
            });
            const result = await response.json();
            if (ticket !== session.current) return null;
            if (!response.ok || !result.success) {
                emitter.emit("compiler_diagnostics", apiDiagnostics(result));
                if (Array.isArray(result.unknownProbes)) {
                    const unknown = new Set<string>(result.unknownProbes);
                    setSelectedProbeIds(current => current.filter(id => !unknown.has(id)));
                }
                throw new Error(formatApiError(result, response.status));
            }
            emitter.emit("compiler_diagnostics", []);
            const responseManifest: TProbeManifestEntry[] = result.probeManifest ?? [];
            setProbeManifest(responseManifest);
            const selectedSignals = selectedProbeIds.length === 0
                ? result.signals
                : Object.fromEntries(responseManifest
                    .filter(entry => selectedProbeIds.includes(entry.id))
                    .map(entry => [entry.runtimeName, result.probeValues?.[entry.id] ?? []]));
            const batchRes: TBatchResult = {
                clocks: result.clocks,
                signals: selectedSignals,
                interpreted: result.interpreted,
                sequential: result.sequential ?? false,
                traceFormatVersion: result.traceFormatVersion,
                samplePhase: result.samplePhase,
                probeManifest: result.probeManifest,
                probeValues: result.probeValues,
                vcd: result.vcd,
            };
            setBatchResult(batchRes);
            return batchRes;
        } catch (err: any) {
            emitter.emit("toast", {message: `Batch sim error: ${err?.message ?? err}`, type: "error"});
            return null;
        } finally {
            setIsBatchRunning(false);
        }
    }, [nodes, edges, moduleName, selectedProbeIds]);

    return {
        simActive,
        beforeEdge,
        simClock,
        simSignals: displayed?.signals ?? null,
        simInterpreted: displayed?.interpreted ?? null,
        edgeView: captured ? {showCaptured, setShowCaptured} : null,
        simHistory,
        simInputs,
        inputSignals,
        isSimulating,
        tick,
        resetSim,
        setInput,
        runBatch,
        runTest,
        runTestbench,
        batchResult,
        isBatchRunning,
        probeManifest,
        selectedProbeIds,
        setSelectedProbeIds,
    };
};
