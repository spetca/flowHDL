import {useCallback, useEffect, useMemo, useRef, useState} from "react";
import {Edge} from "reactflow";
import {TReactFlowNode} from "../../types/TReactFlowNode.ts";
import type {TParam} from "../../types/TBlockProps.ts";
import {hardwareModule} from "../../lib/HardwareGraph.ts";
import {getFlowGraphJson} from "../../lib/ModuleGeneration.ts";
import {emitter} from "../../events/Emitter.ts";
import {deriveSimulationInputs, physicalInputNames} from "../../lib/SimulationInputs.ts";
export {signalName, sanitizeIdentifier} from "../../lib/SignalNames.ts";
import {apiDiagnostics, formatApiError} from "../../lib/ApiDiagnostics.ts";
import {API_BASE} from "../../lib/ApiBase.ts";
import {isExperimentScript} from "../../lib/ExperimentScript.ts";
import {validatePlot} from "../../lib/NativePlots.ts";
import {parseScriptCaptures, type ScriptCapture} from "../../lib/ScriptCapture.ts";
import {StepHistory, type Sample} from "../../lib/SimulationTrace.ts";
import {scriptRunFiles} from "../../lib/ScriptRunFiles.ts";
import {testQueue, Stopped} from "../../lib/TestQueue.ts";
import {sweepCounts, sweepStatus, type SweepResult} from "../../lib/Sweep.ts";
import type {RunOptions} from "../../lib/TestExecution.ts";

export type TSimSignals = Record<string, Sample>;
export type StepControls = {reset?: boolean; inputVectors?: Record<string, number[]>};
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
    probeValues?: TSimSignals;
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
    signals: Record<string, Sample[]>;
    firstSample?: number;
    fromVector?: boolean;
    interpreted?: Record<string, number[]>;
    sequential?: boolean;
    traceFormatVersion?: number;
    samplePhase?: TSimulationPhase;
    probeManifest?: TProbeManifestEntry[];
    probeValues?: Record<string, Sample[]>;
    vcd?: {format: "vcd"; content: string};
};
export type TTestResult = {
    runFiles?: Record<string, string>;
    failureKind?: "assertion" | "execution";
    captures?: ScriptCapture[];
    sweep?: SweepResult;
    stopped?: boolean;
    console?: string;
    pass: boolean;
    clocks: number;
    signals: Record<string, Sample[]>;
    metadata: Record<string, unknown> | null;
    plots: import("../../types/TPlot.ts").TPlot[] | null;
    error: string | null;
};

export const simulationHooks = (
    nodes: TReactFlowNode[],
    edges: Edge[],
    moduleName: string,
    params: TParam[],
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
    const history = useRef(new StepHistory());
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
    simStateRef.current = simState;
    simClockRef.current = simClock;
    const [batchResult, setBatchResult] = useState<TBatchResult | null>(null);
    const [isBatchRunning, setIsBatchRunning] = useState(false);

    const inputSignals = useMemo(() => deriveSimulationInputs(nodes, edges), [nodes, edges]);

    // Initialize simInputs with 0 for every input signal whenever the circuit changes.
    // This ensures tick() always sends valid inputs even if the user never blurs a field.
    useEffect(() => {
        const defaults: Record<string, number> = {};
        for (const sig of inputSignals.flatMap(physicalInputNames)) {
            defaults[sig] = simInputsRef.current[sig] ?? 0;
        }
        simInputsRef.current = defaults;
        setSimInputs(defaults);
    }, [inputSignals]);

    const tick = useCallback(async (
        clocks = 1,
        controls: StepControls = {},
    ): Promise<TBatchResult | null> => {
        const moduleConfig = hardwareModule(getFlowGraphJson(moduleName, nodes, edges, params));
        const ticket = session.current;
        setIsSimulating(true);

        // Read via refs to avoid stale closure.
        const currentInputs = simInputsRef.current;
        const currentState = simStateRef.current;
        const currentClock = simClockRef.current;

        try {
            const body = {
                module: moduleConfig,
                ...(controls.inputVectors ? {inputVectors: controls.inputVectors} : {inputs: currentInputs}),
                integerEncoding: "decimal-string",
                ...(currentState ? {sessionState: currentState} : {}),
                clocks,
                elapsedClocks: currentClock,
                reset: controls.reset === true,
                // Interactive graph inspection keeps every raw wire. Probe
                // selection is applied by readers and by full vector captures.
                probes: [],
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

            if (result.integerEncoding !== "decimal-string" || result.sessionState?.version !== 2) {
                throw Error("Restart Flow to enable exact simulation state.");
            }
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

            const steps: TSimulationStep[] = result.steps;
            const samples = steps.slice(0, -1);
            const final = steps.at(-1);
            if (samples.length !== clocks || final?.phase !== "post_edge" ||
                samples.some((step, i) => step.clock !== i ||
                    step.phase !== (controls.inputVectors || i === 0 ? "pre_edge" : "post_edge"))) {
                throw Error("Incomplete clock capture");
            }

            const next = history.current.append(samples, {
                sequential: result.sequential, samplePhase: "pre_edge",
                traceFormatVersion: result.traceFormatVersion, probeManifest: responseManifest,
            });
            simClockRef.current = currentClock + clocks;
            simStateRef.current = result.sessionState;
            setBeforeEdge(false);
            setSimClock(currentClock + clocks);
            setSample(samples[samples.length - 1]);
            setCaptured(result.sequential ? final : null);
            setShowCaptured(false);
            setSimState(result.sessionState);
            setSimActive(true);
            setBatchResult(next);
            return next;
        } catch (err: any) {
            emitter.emit("toast", {message: `Simulation error: ${err?.message ?? err}`, type: "error"});
            return null;
        } finally {
            setIsSimulating(false);
        }
    }, [nodes, edges, moduleName, params, selectedProbeIds]);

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
        history.current = new StepHistory();
        setProbeManifest([]);
        setBatchResult(null);
    }, []);

    const setInput = useCallback((sigName: string, value: number) => {
        const next = {...simInputsRef.current, [sigName]: value};
        simInputsRef.current = next;  // update immediately so tick() sees the value even before re-render
        setSimInputs(next);
    }, []);

    const runTest = useCallback(async (script: string, options: RunOptions): Promise<TTestResult> => {
        const moduleConfig = hardwareModule(getFlowGraphJson(moduleName, nodes, edges, params));
        const {owner, update, simulator, coverage} = options;
        const payload = {script, module: moduleConfig, trusted: true, legacy: !isExperimentScript(script),
            integerEncoding: "decimal-string", ...(options.case ? {case: options.case} : {})};
        const nothing = {clocks: 0, signals: {}, metadata: null, plots: null};
        try {
            const result = await testQueue.run(owner, {kind: "script", payload}, async id => {
                const {ok, status, body} = await testQueue.result(id);
                if (!ok || !body.success) {
                    emitter.emit("compiler_diagnostics", apiDiagnostics(body));
                    throw new Error(formatApiError(body, status));
                }
                return body;
            }, update);
            emitter.emit("compiler_diagnostics", []);
            if (!result.sweep) return {
                runFiles: scriptRunFiles(script, moduleConfig, result),
                console: result.console,
                failureKind: result.failureKind,
                captures: parseScriptCaptures(result.captures ?? []),
                pass: result.pass,
                clocks: result.clocks,
                signals: result.captures?.[0]?.signals ?? result.signals,
                metadata: result.metadata ?? null,
                plots: result.plots?.map(validatePlot) ?? null,
                error: result.error ?? null,
            };

            // The script stopped at sweep() and returned its values. Now run every combination.
            const sweep: SweepResult = {...result.sweep, simulator, rows: []};
            try {
                await testQueue.run(owner, {kind: "sweep", payload, plan: result.sweep, simulator, coverage}, () => undefined, status => {
                    for (const row of status.rows ?? []) sweep.rows.push(row);
                    sweep.build = status.build ?? undefined;
                    sweep.lineCoverage = status.lineCoverage ?? undefined;
                    update?.(status, sweep);
                });
            } catch (error) {
                if (error instanceof Stopped) return {...nothing, pass: false, stopped: true, error: null, sweep};
                throw error;
            }
            sweep.rows.sort((a, b) => a.index - b.index);
            const status = sweepStatus(sweep.rows), counts = sweepCounts(sweep.rows);
            const summary = {
                pass: status === "pass", failureKind: status === "fail" ? "assertion" as const : status === "error" ? "execution" as const : undefined,
                clocks: sweep.rows.reduce((sum, row) => sum + row.clocks, 0), signals: {}, plots: null, console: result.console,
                metadata: {cases: sweep.total, passed: counts.pass, failed: counts.fail, errors: counts.error},
                error: status === "pass" ? null : `${sweep.total - counts.pass} of ${sweep.total} cases did not pass.`, sweep,
            };
            return {...summary, runFiles: scriptRunFiles(script, moduleConfig, {...summary, success: true, captures: []})};
        } catch (err: any) {
            if (err instanceof Stopped) return {...nothing, pass: false, stopped: true, error: null};
            const error = err?.message ?? String(err);
            emitter.emit("toast", {message: `Script error: ${error}`, type: "error"});
            const failed = {...nothing, pass: false, failureKind: "execution" as const, error};
            return {...failed, runFiles: scriptRunFiles(script, moduleConfig, failed)};
        }
    }, [nodes, edges, moduleName, params]);

    const runBatch = useCallback(async (
        inputVectors: Record<string, number[]>,
        options: {vcd?: boolean} = {},
    ): Promise<TBatchResult | null> => {
        const moduleConfig = hardwareModule(getFlowGraphJson(moduleName, nodes, edges, params));
        const ticket = session.current;
        setIsBatchRunning(true);
        setBatchResult(null);
        try {
            // Projection preserves wire labels. Send all physical names so an
            // obsolete or misspelled input reaches the shared port validator.
            const response = await fetch(`${API_BASE}/api/simulate/batch`, {
                method: "POST",
                headers: {"Content-Type": "application/json"},
                body: JSON.stringify({
                    module: moduleConfig,
                    inputs: inputVectors,
                    integerEncoding: "decimal-string",
                    samplePhase: "pre_edge",
                    vcd: options.vcd === true,
                    probes: selectedProbeIds,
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
            if (result.integerEncoding !== "decimal-string") throw Error("Restart Flow to enable exact simulation traces.");
            const batchRes: TBatchResult = {
                clocks: result.clocks,
                fromVector: true,
                signals: result.signals,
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
    }, [nodes, edges, moduleName, params, selectedProbeIds]);

    return {
        simActive,
        beforeEdge,
        simClock,
        simSignals: displayed?.signals ?? null,
        simInterpreted: displayed?.interpreted ?? null,
        edgeView: captured ? {showCaptured, setShowCaptured} : null,
        simInputs,
        inputSignals,
        isSimulating,
        tick,
        resetSim,
        setInput,
        runBatch,
        runTest,
        batchResult,
        isBatchRunning,
        probeManifest,
        selectedProbeIds,
        setSelectedProbeIds,
    };
};
