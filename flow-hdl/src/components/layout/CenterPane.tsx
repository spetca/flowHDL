import SynthesisPanel from '../flowgraph/SynthesisPanel.tsx';
import OpenDocs from "./OpenDocs.tsx";
import {isStandardModule} from "../../lib/LibraryOrganization.ts";
import AxiExport from "./AxiExport.tsx";
import {captureHash,sameRun} from '../../lib/Cosimulation.ts';
import {useTestSuite} from '../simulation/useTestSuite.ts';
import TestResults from '../simulation/TestResults.tsx';
import {digest} from '../../lib/RtlTrace.ts';
import type {TestMeta} from '../../lib/TestMeta.ts';
import {storeTestRun} from '../../lib/StoreTestRun.ts';
import React, { useEffect, useRef, useState } from "react";
import {workspaceForTab, type Workspace} from "../../lib/Workspace.ts";
import TabContextMenu from './TabContextMenu.tsx';
import {useTheme} from "../../context/ThemeContext.tsx";
import { X, Play, BarChart2, Save, Columns, Maximize2, Minimize2 } from "lucide-react";
import PlotPane from "./PlotPane.tsx";
import Editor from "@monaco-editor/react";
import {generatedDirectory} from "../../lib/ProjectPaths.ts";
import RtlEditor from "./RtlEditor.tsx";
import LinkedHdl, {PaneDivider} from "./LinkedHdl.tsx";
import {useReactFlow} from "reactflow";
import type {TFileMeta} from "../../hooks/controls/FileManagerHooks.ts";
import Graph from "../flowgraph/Graph.tsx";
import { TGraphProps } from "../../types/TGraphProps.ts";
import { TCenterTab } from "../../types/TCenterTab.ts";
import { TTest } from "../../types/TTest.ts";
import { TBatchResult, TTestResult } from "../../hooks/simulation/SimulationHooks.ts";
import {emitter} from "../../events/Emitter.ts";
import {scriptOutcome} from "../../lib/ScriptOutcome.ts";
import ScriptCaptureViewer from "../simulation/ScriptCaptureViewer.tsx";
import VcdViewer from "../simulation/VcdViewer.tsx";
import SavedRunViewer from "../simulation/SavedRunViewer.tsx";
import type {CaptureInspection} from "../../lib/ScriptCapture.ts";

// ─── Waveform viewer ──────────────────────────────────────────────────────────

const WAVE_COLOR = "var(--wave)"
const CURSOR_W = 96            // width of cursor value column;
const ROW_H = 44;
const TICK_H = 22;
const LABEL_W = 128;
const BUS_BAND = 11;
const BUS_XING = 5;
const FMTS = ["dec", "hex", "bin"] as const;
type WaveFmt = (typeof FMTS)[number];

function fmtValue(v: number, fmt: WaveFmt): string {
    if (fmt === "hex") return v < 0 ? "-" + ((-v) & 0xffff).toString(16).toUpperCase() : v.toString(16).toUpperCase().padStart(2, "0");
    if (fmt === "bin") return (v >>> 0).toString(2);
    return String(v);
}

function binaryPath(values: number[], ppt: number): string {
    if (!values.length) return "";
    const HI = ROW_H * 0.18;
    const LO = ROW_H * 0.82;
    let d = `M 0 ${(values[0] ? HI : LO).toFixed(1)}`;
    for (let i = 1; i < values.length; i++) {
        const x = (i * ppt).toFixed(1);
        if (values[i] !== values[i - 1]) d += ` H ${x} V ${(values[i] ? HI : LO).toFixed(1)}`;
    }
    d += ` H ${(values.length * ppt).toFixed(1)}`;
    return d;
}

function sequentialClockPath(clocks: number, ppt: number, preEdge: boolean): string {
    // Each batch sample = one full clock period (ctx.tick() advances one full period).
    // Sample intervals start low. Post-edge captures start on a rising edge.
    const HI = ROW_H * 0.18;
    const LO = ROW_H * 0.82;
    let d = `M 0 ${LO}`;
    for (let i = 0; i < clocks; i++) {
        const xMid = ((i + 0.5) * ppt).toFixed(1);
        const xEnd = ((i + 1) * ppt).toFixed(1);
        d += preEdge
            ? ` H ${xMid} V ${HI} H ${xEnd} V ${LO}`
            : ` V ${HI} H ${xMid} V ${LO} H ${xEnd}`;
    }
    return d;
}

function renderBusSegments(values: number[], ppt: number, color: string, fmt: WaveFmt): React.ReactElement[] {
    const MID = ROW_H / 2;
    const top = MID - BUS_BAND;
    const bot = MID + BUS_BAND;
    const out: React.ReactElement[] = [];
    let start = 0;
    for (let i = 1; i <= values.length; i++) {
        if (i === values.length || values[i] !== values[start]) {
            const x0 = start * ppt;
            const x1 = i * ppt;
            const w = x1 - x0;
            const xing = Math.min(BUS_XING, w / 2);
            const d = [
                `M ${x0.toFixed(1)},${MID}`,
                `L ${(x0 + xing).toFixed(1)},${top}`,
                `H ${(x1 - xing).toFixed(1)}`,
                `L ${x1.toFixed(1)},${MID}`,
                `L ${(x1 - xing).toFixed(1)},${bot}`,
                `H ${(x0 + xing).toFixed(1)} Z`,
            ].join(" ");
            out.push(<path key={`s${start}`} d={d} fill={color} fillOpacity={0.09} stroke={color} strokeWidth={1} strokeLinejoin="round" />);
            if (w > 14) {
                out.push(
                    <text key={`l${start}`} x={((x0 + x1) / 2).toFixed(1)} y={(MID + 3.5).toFixed(1)}
                        textAnchor="middle" fill={color} fontSize={9} fontFamily="monospace" style={{ userSelect: "none" }}>
                        {fmtValue(values[start], fmt)}
                    </text>
                );
            }
            start = i;
        }
    }
    return out;
}

// Returns the smallest "nice" step number (1, 2, 5, 10, 20, 50, …) >= minStep
function niceStep(minStep: number): number {
    if (minStep <= 1) return 1;
    const exp = Math.floor(Math.log10(minStep));
    const base = Math.pow(10, exp);
    for (const m of [1, 2, 5, 10]) {
        if (base * m >= minStep) return base * m;
    }
    return base * 10;
}

const WaveformViewer = ({ batchResult }: { batchResult: TBatchResult }) => {
    const outerRef = useRef<HTMLDivElement>(null);
    const scrollRef = useRef<HTMLDivElement>(null);
    const [containerW, setContainerW] = useState(900);
    const [hidden, setHidden] = useState<Record<string, boolean>>({});
    const [formats, setFormats] = useState<Record<string, WaveFmt>>({});
    const [cursorTick, setCursorTick] = useState<number | null>(null);
    const [cursorPinned, setCursorPinned] = useState(false);
    const [search, setSearch] = useState("");
    const [pptOverride, setPptOverride] = useState<number | null>(null);
    const [signalOrder, setSignalOrder] = useState<string[]>(() => Object.keys(batchResult.signals));
    const dragItem = useRef<string | null>(null);
    const [dragOver, setDragOver] = useState<string | null>(null);

    useEffect(() => {
        const el = outerRef.current;
        if (!el) return;
        const ro = new ResizeObserver(entries => setContainerW(entries[0].contentRect.width));
        ro.observe(el);
        return () => ro.disconnect();
    }, []);

    // Non-passive wheel listener so we can preventDefault() during Ctrl+scroll zoom
    useEffect(() => {
        const el = scrollRef.current;
        if (!el) return;
        const onWheel = (e: WheelEvent) => {
            if (!e.ctrlKey && !e.metaKey) return;
            e.preventDefault();
        };
        el.addEventListener("wheel", onWheel, { passive: false });
        return () => el.removeEventListener("wheel", onWheel);
    }, []);

    // Preserve signal order across ticks — add new signals, remove stale ones, keep existing order
    useEffect(() => {
        setSignalOrder(prev => {
            const newKeys = Object.keys(batchResult.signals);
            const kept = prev.filter(k => k in batchResult.signals);
            const added = newKeys.filter(k => !prev.includes(k));
            return [...kept, ...added];
        });
    }, [batchResult]);

    const clocks = batchResult.clocks;
    const availW = Math.max(1, containerW - LABEL_W - (cursorTick !== null ? CURSOR_W : 0));
    const fitPpt = Math.max(1, availW / Math.max(1, clocks));
    const ppt = pptOverride ?? fitPpt;
    const contentW = Math.ceil(ppt * clocks);
    const totalW = Math.max(contentW, availW);

    const isBinary = (vals: number[]) => vals.every(v => v === 0 || v === 1);
    const getFmt = (name: string): WaveFmt => formats[name] ?? "dec";
    const cycleFmt = (name: string) => setFormats(p => {
        const cur = p[name] ?? "dec";
        const next = FMTS[(FMTS.indexOf(cur) + 1) % FMTS.length];
        return { ...p, [name]: next };
    });

    // Nice tick marks targeting ~60px spacing
    const tickStep = niceStep(Math.max(1, 60 / ppt));
    const ticks: number[] = [];
    for (let t = 0; t < clocks; t += tickStep) ticks.push(t);

    const handleMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
        if (cursorPinned || clocks < 1) return;
        if (!scrollRef.current) return;
        const rect = scrollRef.current.getBoundingClientRect();
        const visibleX = e.clientX - rect.left;
        if (visibleX < LABEL_W) { setCursorTick(null); return; }
        const chartX = visibleX - LABEL_W + scrollRef.current.scrollLeft;
        setCursorTick(Math.max(0, Math.min(clocks - 1, Math.floor(chartX / ppt))));
    };

    // Ctrl/Cmd+scroll → zoom toward cursor; plain scroll → native pan
    const handleWheel = (e: React.WheelEvent<HTMLDivElement>) => {
        if (!e.ctrlKey && !e.metaKey) return;
        e.preventDefault();
        if (!scrollRef.current) return;

        const rect = scrollRef.current.getBoundingClientRect();
        const visibleX = e.clientX - rect.left;
        const currentPpt = pptOverride ?? fitPpt;
        const chartX = Math.max(0, visibleX - LABEL_W) + scrollRef.current.scrollLeft;
        const tickAtCursor = chartX / currentPpt;

        const factor = e.deltaY < 0 ? 1.35 : (1 / 1.35);
        const newPpt = Math.max(0.5, Math.min(4096, currentPpt * factor));
        setPptOverride(newPpt);

        // Scroll so the tick under the cursor stays in place
        const newScrollLeft = tickAtCursor * newPpt - Math.max(0, visibleX - LABEL_W);
        requestAnimationFrame(() => {
            if (scrollRef.current) scrollRef.current.scrollLeft = Math.max(0, newScrollLeft);
        });
    };

    const zoomBy = (factor: number) => {
        const currentPpt = pptOverride ?? fitPpt;
        const newPpt = Math.max(0.5, Math.min(4096, currentPpt * factor));
        setPptOverride(newPpt);
        // Zoom toward horizontal center of visible chart area
        if (scrollRef.current) {
            const visCenter = scrollRef.current.clientWidth / 2 - LABEL_W;
            const tickAtCenter = (visCenter + scrollRef.current.scrollLeft) / currentPpt;
            const newScrollLeft = tickAtCenter * newPpt - visCenter;
            requestAnimationFrame(() => {
                if (scrollRef.current) scrollRef.current.scrollLeft = Math.max(0, newScrollLeft);
            });
        }
    };

    const curX = cursorTick !== null ? cursorTick * ppt : null;
    const zoomPct = Math.round((pptOverride ?? fitPpt) / fitPpt * 100);

    // signalOrder may lag batchResult on first render — filter to valid keys
    const orderedSignals = signalOrder.filter(k => k in batchResult.signals && k.toLowerCase().includes(search.toLowerCase()));
    const visibleSignals = orderedSignals.filter(k => !hidden[k]);

    const reorderSignals = (from: string, to: string) => {
        if (from === to) return;
        setSignalOrder(prev => {
            const next = [...prev];
            const fi = next.indexOf(from);
            const ti = next.indexOf(to);
            next.splice(fi, 1);
            next.splice(ti, 0, from);
            return next;
        });
    };

    return (
        <div ref={outerRef} className="dsp-waveforms flex flex-col h-full min-h-0 bg-[var(--canvas)]" tabIndex={0} aria-label="Hardware waveform viewer"
            onKeyDown={event => {
                if ((event.target as HTMLElement).matches("input, textarea, select")) return;
                if (["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key) && clocks > 0) {
                    event.preventDefault(); event.stopPropagation();
                    setCursorPinned(true);
                    setCursorTick(current => event.key === "Home" ? 0 : event.key === "End" ? clocks - 1
                        : Math.max(0, Math.min(clocks - 1, (current ?? 0) + (event.key === "ArrowRight" ? 1 : -1))));
                }
                if (event.key === "Escape") { setCursorPinned(false); setCursorTick(null); }
            }}>
            {/* Toolbar */}
            <div className="flex-shrink-0 flex flex-wrap items-center justify-end gap-2 px-3 py-2 border-b border-border">
                <input type="search" aria-label="Filter waveform signals" placeholder="Find signal…" value={search}
                    onChange={event => setSearch(event.target.value)}
                    className="mr-auto rounded border border-border bg-black/30 px-2 py-1 text-xs text-gray-200" />
                <span className="text-xs text-gray-400">{!batchResult.sequential ? "Settled samples" : batchResult.samplePhase === "pre_edge" ? "Samples before rising edges" : "Post-edge samples"}</span>
                <button aria-pressed={cursorPinned} onClick={() => { setCursorPinned(!cursorPinned); if (cursorTick === null && clocks > 0) setCursorTick(0); }}
                    title="Pin the cursor, then use Left/Right or Home/End. Escape releases it."
                    className="rounded border border-border px-2 py-1 text-xs text-cyan">{cursorPinned ? "Unpin cursor" : "Pin cursor"}</button>
                <span className="text-[8px] font-mono text-gray-700 mr-1" title="Ctrl+scroll to zoom">ctrl+scroll</span>
                <div className="flex items-center gap-1 text-[8px] font-mono">
                    <button onClick={() => zoomBy(1 / 1.5)}
                        className="px-2 py-0.5 border border-border rounded-sm text-gray-500 hover:text-gray-300 hover:border-gray-600 transition-colors">−</button>
                    <button onClick={() => setPptOverride(null)}
                        className="px-2 py-0.5 border border-border rounded-sm text-gray-500 hover:text-gray-300 hover:border-gray-600 transition-colors">fit</button>
                    <button onClick={() => zoomBy(1.5)}
                        className="px-2 py-0.5 border border-border rounded-sm text-gray-500 hover:text-gray-300 hover:border-gray-600 transition-colors">+</button>
                </div>
                <div className="text-[8px] font-mono text-gray-600 text-right tabular-nums" style={{ minWidth: 80 }}>
                    {cursorTick !== null ? `t = ${cursorTick}` : `${clocks} ticks`}
                    <span className="text-gray-700 ml-1">{zoomPct}%</span>
                </div>
            </div>

            {/* Body: scrollable waveforms + cursor value column */}
            <div className="flex flex-1 min-h-0">

                {/* Scrollable waveform area */}
                <div ref={scrollRef} className="flex-1 min-h-0 overflow-auto custom-scrollbar"
                    onMouseMove={handleMouseMove}
                    onMouseLeave={() => { if (!cursorPinned) setCursorTick(null); }}
                    onWheel={handleWheel}>
                    <div style={{ minWidth: LABEL_W + contentW }}>

                        {/* Tick axis — sticky top */}
                        <div className="flex sticky top-0 z-10 bg-[var(--canvas)] border-b border-border/50">
                            <div style={{ width: LABEL_W, minWidth: LABEL_W, height: TICK_H }}
                                className="sticky left-0 z-20 bg-[var(--canvas)] border-r border-border/30 flex-shrink-0 flex items-end px-2 pb-1">
                                <span className="text-[7px] font-mono text-gray-700">{batchResult.sequential && batchResult.samplePhase !== "pre_edge" ? "Clock" : "Sample"}</span>
                            </div>
                            <svg width={totalW} height={TICK_H} className="flex-shrink-0 block">
                                {ticks.map(t => (
                                    <g key={t} transform={`translate(${(t * ppt).toFixed(1)}, 0)`}>
                                        <line x1={0} y1={TICK_H - 6} x2={0} y2={TICK_H} stroke="var(--border)" strokeWidth={1} />
                                        <text x={3} y={TICK_H - 8} fill="var(--muted)" fontSize={8} fontFamily="monospace">{t+(batchResult.sequential && batchResult.samplePhase !== "pre_edge" ? 1 : 0)}</text>
                                    </g>
                                ))}
                                {curX !== null && (
                                    <line x1={curX} y1={0} x2={curX} y2={TICK_H} stroke="rgba(0,229,255,0.7)" strokeWidth={1} />
                                )}
                            </svg>
                        </div>

                        {/* Clock row */}
                        <div className="flex border-b border-border/25">
                            <div style={{ width: LABEL_W, minWidth: LABEL_W, height: ROW_H }}
                                className="sticky left-0 z-20 bg-[var(--canvas)] border-r border-border/30 flex-shrink-0 flex items-center px-3">
                                <span className="text-[9px] font-mono text-cyan/70">clk</span>
                            </div>
                            <svg width={totalW} height={ROW_H} className="flex-shrink-0 block">
                                {batchResult.sequential && (
                                    <path d={sequentialClockPath(clocks, ppt, batchResult.samplePhase === "pre_edge")} fill="none" stroke="rgba(0,229,255,0.4)" strokeWidth={1.5} />
                                )}
                                {curX !== null && <line x1={curX} y1={0} x2={curX} y2={ROW_H} stroke="rgba(0,229,255,0.4)" strokeWidth={1} />}
                            </svg>
                        </div>

                        {/* Signal rows — all signals rendered; hidden ones show no waveform */}
                        {orderedSignals.map((name) => {
                            const values = batchResult.signals[name];
                            const isHidden = !!hidden[name];
                            const binary = isBinary(values);
                            const fmt = getFmt(name);
                            const isDragTarget = dragOver === name;
                            return (
                                <div
                                    key={name}
                                    className={`flex border-b border-border/20 last:border-0 transition-colors ${isDragTarget ? "bg-[#39FF6E]/5 border-t border-t-[#39FF6E]/30" : ""}`}
                                    style={{ opacity: isHidden ? 0.35 : 1 }}
                                    draggable
                                    onDragStart={() => { dragItem.current = name; }}
                                    onDragEnd={() => { setDragOver(null); dragItem.current = null; }}
                                    onDragOver={e => { e.preventDefault(); setDragOver(name); }}
                                    onDrop={e => { e.preventDefault(); if (dragItem.current) reorderSignals(dragItem.current, name); setDragOver(null); }}
                                >
                                    {/* Sticky label */}
                                    <div style={{ width: LABEL_W, minWidth: LABEL_W, height: ROW_H }}
                                        className="sticky left-0 z-20 bg-[var(--canvas)] border-r border-border/30 flex-shrink-0 flex items-center gap-1 px-1">
                                        {/* Drag handle */}
                                        <span className="text-[8px] text-gray-700 hover:text-gray-500 cursor-grab active:cursor-grabbing select-none flex-shrink-0 px-0.5">⋮⋮</span>
                                        {/* Visibility dot */}
                                        <button
                                            onClick={() => setHidden(p => ({ ...p, [name]: !p[name] }))}
                                            className="flex-shrink-0 w-2 h-2 rounded-full border transition-colors"
                                            style={{
                                                background: isHidden ? "transparent" : WAVE_COLOR,
                                                borderColor: isHidden ? "var(--muted)" : WAVE_COLOR,
                                            }}
                                            title={isHidden ? "Show signal" : "Hide signal"}
                                        />
                                        {/* Name + range */}
                                        <div className="flex flex-col min-w-0 flex-1">
                                            <span className="text-[9px] font-mono truncate leading-tight" style={{ color: isHidden ? "var(--muted)" : WAVE_COLOR }}>{name}</span>
                                            {!isHidden && (
                                                <span className="text-[7px] font-mono text-gray-700 leading-tight">
                                                    {fmtValue(Math.min(...values), fmt)}…{fmtValue(Math.max(...values), fmt)}
                                                </span>
                                            )}
                                        </div>
                                        {/* Format toggle */}
                                        {!isHidden && (
                                            <button onClick={() => cycleFmt(name)}
                                                className="text-[7px] font-mono uppercase text-gray-700 hover:text-gray-300 border border-transparent hover:border-border/50 rounded px-1 py-0.5 transition-colors flex-shrink-0">
                                                {fmt}
                                            </button>
                                        )}
                                    </div>
                                    {/* Chart */}
                                    <svg width={totalW} height={ROW_H} className="flex-shrink-0 block">
                                        {!isHidden && (binary
                                            ? <path d={binaryPath(values, ppt)} fill="none" stroke={WAVE_COLOR} strokeWidth={1.5} />
                                            : renderBusSegments(values, ppt, WAVE_COLOR, fmt)
                                        )}
                                        {curX !== null && <line x1={curX} y1={0} x2={curX} y2={ROW_H} stroke="rgba(0,229,255,0.35)" strokeWidth={1} />}
                                    </svg>
                                </div>
                            );
                        })}

                    </div>
                </div>

                {/* Cursor value column — appears on hover, aligned to waveform rows */}
                {cursorTick !== null && (
                    <div className="flex-shrink-0 flex flex-col border-l border-border bg-panel overflow-hidden" style={{ width: CURSOR_W }}>
                        {/* Tick header */}
                        <div className="flex-shrink-0 flex items-center justify-center border-b border-border/50" style={{ height: TICK_H }}>
                            <span className="text-[8px] font-mono text-cyan/70">{batchResult.sequential && batchResult.samplePhase !== "pre_edge" ? "Clk "+(cursorTick+1) : "S "+cursorTick}</span>
                        </div>
                        {/* Clock value */}
                        <div className="flex-shrink-0 flex items-center px-3 border-b border-border/25" style={{ height: ROW_H }}>
                            <span className="text-[9px] font-mono text-cyan/50">
                                {batchResult.sequential ? (batchResult.samplePhase === "pre_edge" ? "0" : "↑") : "—"}
                            </span>
                        </div>
                        {/* Per-signal values — match orderedSignals for row alignment */}
                        {orderedSignals.map((name) => {
                            const isHidden = !!hidden[name];
                            const values = batchResult.signals[name];
                            const fmt = getFmt(name);
                            const val = cursorTick < values.length ? values[cursorTick] : null;
                            const interp = batchResult.interpreted?.[name];
                            const interpVal = interp && cursorTick < interp.length ? interp[cursorTick] : null;
                            return (
                                <div key={name} className="flex-shrink-0 flex flex-col justify-center px-3 border-b border-border/20 last:border-0"
                                    style={{ height: ROW_H, opacity: isHidden ? 0.35 : 1 }}>
                                    {!isHidden && (
                                        <>
                                            <span className="text-[9px] font-mono leading-tight" style={{ color: WAVE_COLOR }}>
                                                {val !== null ? fmtValue(val, fmt) : "—"}
                                            </span>
                                            {interpVal !== null && (
                                                <span className="text-[7px] font-mono text-amber-400/70 leading-tight">
                                                    {interpVal.toFixed(4)}
                                                </span>
                                            )}
                                        </>
                                    )}
                                </div>
                            );
                        })}
                    </div>
                )}

            </div>
        </div>
    );
};

const monacoLang = (name: string) =>
    name.endsWith(".py") ? "python"
    : name.endsWith(".json") ? "json"
    : name.endsWith(".v") || name.endsWith(".sv") ? "verilog"
    : "plaintext";

type Props = TGraphProps & {
    hdlBeside: boolean
    setHdlBeside: (visible:boolean) => void
    refreshHdl: () => void
    traceFiles: TFileMeta[]
    traceRoot: TGraphProps["nodes"]
    synthesisRoot: import('../../types/TModuleConfig.ts').TModuleConfig
    synthesisOpen:boolean
    closeSynthesis:()=>void
    showOrigin: (path: string[],enterModule?:boolean) => void
    workspace: Workspace
    projectPath: string | null
    selectedResult:string
    selectResult:(id:string)=>void
    clearInspection:()=>void
    currentDesignKey:string
    showCaptureGraph:()=>void
    captureInspection: CaptureInspection | null
    inspectCapture: (value: CaptureInspection) => void
    tabs: TCenterTab[]
    setTabs: React.Dispatch<React.SetStateAction<TCenterTab[]>>
    activeTab: string
    setActiveTab: (id: string) => void
    closeTab: (id: string) => void
    openTab: (tab: TCenterTab) => void
    // Test management
    tests: TTest[]
    setTests: React.Dispatch<React.SetStateAction<TTest[]>>
    authorizeTests: () => Promise<boolean>
    runTest: (script: string, trusted?: boolean) => Promise<TTestResult | null>
}

const CenterPane = ({
    hdlState, hdlBeside, setHdlBeside, refreshHdl, workspace, projectPath, traceFiles, traceRoot, showOrigin, synthesisRoot, synthesisOpen, closeSynthesis,
    selectedResult, selectResult, clearInspection, currentDesignKey, showCaptureGraph, captureInspection, inspectCapture,
    searchEntries, beforeInsert,
    tabs, setTabs, activeTab, setActiveTab, closeTab, openTab,
    tests, setTests, runTest, authorizeTests,
    // Graph props
    nodes, edges, setNodes, setEdges,
    onNodesChange, onEdgesChange, onConnect,
    onDrop, onDragOver, generateHDL, moduleName, setModuleName, isGenerating,
    hierarchyPath, breadCrumbs, removeBreadCrumb, onNodeDragStart, onNodeDragStop,
}: Props) => {
    const {theme} = useTheme();
    const {fitView} = useReactFlow();
    const [focus, setFocus] = useState<{file: TFileMeta; path?: string[]}>();
    const openRtl = (file: TFileMeta, path?: string[]) => {
        setFocus({file, path});
        openTab({id: "hdl_" + file.fileName, kind: "hdl", file, label: file.fileName, readOnly: true});
    };
    const selected = nodes.filter(node => node.selected);
    const origin = [...hierarchyPath, selected[0]?.id];
    const [graphWidth, resizeGraph] = useState(50);
    const split = activeTab === "diagram" && hdlBeside && !synthesisOpen;
    const [synthesisWidth,resizeSynthesis]=useState(55);
    const [expanded,setExpanded]=useState(false);
    const [timingPaths,setTimingPaths]=useState<string[][]>([]);
    const highlight=React.useCallback((paths:string[][])=>{
        setTimingPaths(paths);
        if (paths.length) setExpanded(false);
    },[]);
    const fullReport=synthesisOpen && expanded;
    const sideBySide=split || (synthesisOpen && !expanded);
    const wasOpen=useRef(false);
    useEffect(()=>{
        if (!synthesisOpen && !wasOpen.current) return;
        wasOpen.current=synthesisOpen;
        if (!synthesisOpen) setExpanded(false);
        if (fullReport || activeTab!=='diagram') return;
        let frame=requestAnimationFrame(()=>{
            frame=requestAnimationFrame(()=>void fitView({padding:0.12,minZoom:0.01,maxZoom:1.3}));
        });
        return ()=>cancelAnimationFrame(frame);
    },[synthesisOpen,fullReport,activeTab,fitView]);
    const canvas = useRef<HTMLDivElement>(null);
    // Keep the inspected block visible across window and divider resizes.
    const selectedId = selected.length===1 ? selected[0].id : undefined;
    useEffect(() => {
        const graph = canvas.current?.querySelector(".react-flow");
        if (!sideBySide || !graph) return;
        let frame = 0;
        let initial = true;
        const observer = new ResizeObserver(() => {
            if (initial) {initial=false; return;}
            cancelAnimationFrame(frame);
            frame = requestAnimationFrame(() => {
                void fitView({nodes:selectedId ? [{id:selectedId}] : undefined, padding:selectedId ? 0.85 : 0.12,
                    minZoom:0.01,maxZoom:1.4});
            });
        });
        observer.observe(graph);
        return () => {observer.disconnect(); cancelAnimationFrame(frame);};
    }, [sideBySide,selectedId,fitView]);
    const toggleHdl = () => {
        if (synthesisOpen) closeSynthesis();
        setHdlBeside(!hdlBeside);
        if (!hdlBeside && !traceFiles.length && !isGenerating && hdlState!=="HDL unverified") refreshHdl();
        requestAnimationFrame(() => requestAnimationFrame(() => {
            void fitView({padding:0.12, minZoom:0.01, maxZoom:1.3});
        }));
    };
    const label = (path: string[]) => {
        let level = traceRoot;
        return path.map(id => {
            const node = level.find(n => n.id === id);
            level = node?.data.graph?.nodes ?? [];
            return node?.data.name ?? id;
        }).join(" / ");
    };
    const show = (path: string[],enterModule=false) => {
        setExpanded(false);
        if (enterModule) {
            // Synthesis can keep leaf cells such as ROMs as separate instances.
            let level=traceRoot;
            for (const id of path) {
                const graph=level.find(node=>node.id===id)?.data.graph;
                if (!graph) {enterModule=false;break;}
                level=graph.nodes;
            }
        }
        showOrigin(path,enterModule);
        requestAnimationFrame(() => requestAnimationFrame(() => {
            void fitView({nodes: enterModule ? undefined : [{id: path[path.length - 1]}], padding: enterModule ? 0.12 : 1, minZoom:0.01, maxZoom: 1.4, duration: 200});
        }));
    };
    const currentTests = useRef(tests);
    currentTests.current = tests;
    const currentProject = useRef(projectPath);
    currentProject.current = projectPath;

    const saveFileTab = async (tab: Extract<TCenterTab, {kind: "hdl"}>) => {
        if (!tab.filePath || tab.readOnly || !window.electronAPI) return;
        try {
            await window.electronAPI.writeFile(tab.filePath, tab.file.fileContent);
            emitter.emit('project_files_changed');
            setTabs(current => current.map(item => item.id === tab.id ? {...item, dirty: false} : item));
            emitter.emit("toast", {message: `Saved ${tab.label}`, type: "success"});
        } catch (error) {
            emitter.emit("toast", {message: `Could not save ${tab.label}: ${String(error)}`, type: "error"});
        }
    };

    const updateTestScript = (id: string, script: string) => {
        setTests(prev => prev.map(t => t.id === id ? { ...t, script, status: "idle", meta:undefined, metadata:null, clocks:null, console: undefined, errorMsg: null, plots: null, captures: undefined, runFiles: undefined, savedRunPath: undefined, storageError: undefined } : t));
    };

    const [tabMenu,setTabMenu]=useState<{id:string;x:number;y:number}|null>(null);
    const dismissTabMenu=React.useCallback(()=>setTabMenu(null),[]);
    const running=useRef(new Set<string>());
    const runSelectedTest = async (test: TTest, fromSummary=false):Promise<TTest|undefined> => {
        if (!fromSummary && suite.locked.current) return;
        if (running.current.has(test.id)) return;
        if (!await authorizeTests()) return
        if (running.current.has(test.id)) return
        running.current.add(test.id);
        try {
            const previous=tabs.filter((tab):tab is Extract<TCenterTab,{kind:'saved-run'}> =>
                tab.kind==='saved-run' && tab.run.testId===test.id);
            if (captureInspection && (test.captures?.includes(captureInspection.capture) ||
                previous.some(tab=>tab.run.captures.includes(captureInspection.capture)))) clearInspection();
            setTabs(prev=>prev.filter(tab=>tab.id!=='plot-'+test.id && tab.id!=='capture-'+test.id &&
                !tab.id.startsWith('vcd:'+test.id+':') && !previous.some(old=>tab.id===old.id || tab.id.startsWith(old.path+':'))));
            setTests(prev => prev.map(t => t.id === test.id ? { ...t, status: "running", plots:null, captures:undefined, runFiles:undefined, meta:undefined, metadata:null, clocks:null, errorMsg:null, console:undefined, storageError:undefined } : t));
            // The explicit Run action authorizes this local execution. Opening or
            // editing a project never executes its Python scripts.
            const git=projectPath ? window.electronAPI?.projectGitHash?.(projectPath).catch(()=>null) : null;
            const startedAt=new Date().toISOString();
            const start=performance.now();
            const result = await runTest(test.script, true);
            const durationMs=Math.round(performance.now()-start);
            const status=result?.pass ? "pass" : result?.failureKind==="assertion" ? "fail" : "error";
            const meta:TestMeta={startedAt,durationMs,status,clocks:result?.clocks ?? 0,
                metrics:result?.metadata ?? {},gitHash:await git ?? null,scriptHash:await digest(test.script),designHash:await digest(currentDesignKey)};
            if (result?.runFiles) {
                const files=result.runFiles;
                if(result.captures?.length) meta.captureHash=await captureHash(files['results.json']);
                if(sameRun(test.meta,meta)) meta.cosim=test.meta?.cosim;
                files['manifest.json']=JSON.stringify({...JSON.parse(files['manifest.json']),meta,test:{id:test.id,name:test.name}});
            }
            const {savedRunPath,storageError} = projectPath && result?.runFiles
                ? await storeTestRun(projectPath,test,result.runFiles) : {savedRunPath:undefined,storageError:undefined};
            if (currentProject.current !== projectPath || currentTests.current.find(item => item.id === test.id)?.script !== test.script) return;
            const plots = result?.plots ?? null;
            const completed:TTest={
                ...test,
                status, meta,
                failureKind: result?.failureKind,
                clocks: result?.clocks ?? null,
                errorMsg: result?.error ?? null,
                metadata: result?.metadata ?? null,
                plots,
                console: result?.console,
                captures: result?.captures,
                runFiles: result?.runFiles,
                savedRunPath,
                storageError,
            };
            setTests(prev=>prev.map(t=>t.id===test.id ? {...completed,name:t.name} : t));
            // Open plot tab if plots returned and not in quiet mode
            if (!fromSummary && result?.pass && !storageError && plots && plots.length > 0 && !test.quiet) {
                const plotTabId = `plot-${test.id}`;
                openTab({ id: plotTabId, kind: "plot", label: `${test.name} · plots`, plots, testName: test.name });
            }
            return completed;
        } catch (error) {
            if (currentProject.current===projectPath) setTests(items=>items.map(item=>item.id===test.id && item.status==='running'
                ? {...item,status:'error',errorMsg:String(error)} : item));
        } finally {running.current.delete(test.id);}
    };

    const suite=useTestSuite(tests,projectPath,currentDesignKey,setTests,runSelectedTest);

    const saveScriptRun = async (test: TTest) => {
        if (!test.runFiles || !window.electronAPI?.saveScriptRun) return;
        try {
            const savedRunPath = await window.electronAPI.saveScriptRun(test.runFiles);
            if (!savedRunPath) return;
            emitter.emit("toast", {message: `Run saved to ${savedRunPath}`, type: "success"});
        } catch (error) {
            emitter.emit("toast", {message: `Could not save run: ${String(error)}`, type: "error"});
        }
    };

    return (
        <div className="flex-1 min-w-0 flex flex-col">
            {tabMenu && tabs.some(tab=>tab.id===tabMenu.id) && <TabContextMenu tabs={tabs.filter(tab => workspaceForTab(tab) === workspace)} target={tabMenu.id}
                x={tabMenu.x} y={tabMenu.y} closeTab={closeTab} dismiss={dismissTabMenu} />}
            {/* Tab bar */}
            <div className="flex-shrink-0 flex items-end border-b border-border bg-panel overflow-x-auto">
                {workspace==='results' && <button className="shrink-0 border-r border-border px-4 py-2 text-xs text-cyan" aria-current={activeTab==='results-home'?'page':undefined} onClick={()=>setActiveTab('results-home')}>Summary</button>}
                {tabs.filter(tab => workspaceForTab(tab) === workspace).map(tab => (
                    <div
                        key={tab.id}
                        data-center-tab={tab.id}
                        tabIndex={0}
                        onContextMenu={event=>{event.preventDefault();setTabMenu({id:tab.id,x:event.clientX,y:event.clientY});}}
                        onKeyDown={event=>{
                            if(event.key==='ContextMenu'||(event.shiftKey&&event.key==='F10')) {
                                event.preventDefault();const rect=event.currentTarget.getBoundingClientRect();
                                setTabMenu({id:tab.id,x:rect.left,y:rect.bottom});
                            } else if(event.key==='Enter'||event.key===' ') {event.preventDefault();setActiveTab(tab.id);}
                        }}
                        onClick={() => setActiveTab(tab.id)}
                        className={`group flex items-center gap-1.5 px-3 py-1.5 cursor-pointer border-r border-border flex-shrink-0 transition-colors ${
                            activeTab === tab.id
                                ? "bg-[var(--canvas)] text-gray-200 border-t-2 border-t-cyan"
                                : "text-gray-600 hover:text-gray-400 hover:bg-white/3"
                        }`}
                        style={{ marginTop: activeTab === tab.id ? 0 : 2 }}
                    >
                        <span className="text-xs whitespace-nowrap">{tab.kind === "test" ? `${tests.find(test => test.id === tab.id)?.name ?? tab.test.name}.py` : tab.label}{tab.kind === "hdl" && tab.dirty ? " ●" : ""}</span>
                        {tab.id !== "diagram" && (
                            <button
                                onClick={e => { e.stopPropagation(); closeTab(tab.id); }}
                                aria-label={`Close ${tab.label}`}
                                className="opacity-50 group-hover:opacity-100 focus:opacity-100 text-gray-600 hover:text-gray-300 transition-all"
                            >
                                <X className="w-3 h-3" />
                            </button>
                        )}
                    </div>
                ))}
                {workspace==="graph" && <div className="sticky right-0 ml-auto flex shrink-0 items-center gap-3 bg-panel px-3 py-1.5 text-xs">
                    <span role="status" aria-label="HDL status"
                        title={hdlState==="HDL up to date" ? "The loaded Verilog matches this graph. Simulation uses the current graph independently." : "Simulation uses the current graph. Export HDL to get matching Verilog files."}
                        className={hdlState==="HDL up to date" ? "text-[var(--wave)]" : hdlState==="HDL not generated" ? "text-[var(--muted)]" : "text-amber-500"}>
                        {hdlState}{hdlState==="HDL up to date" && !projectPath && " · in memory"}
                    </span>
                    {activeTab==="diagram" && isStandardModule(moduleName) && <OpenDocs id={moduleName}/>}
                    {activeTab==="diagram" && moduleName==="difi_core" && <AxiExport moduleName={moduleName} nodes={nodes} edges={edges}/>}
                    {activeTab==="diagram" && <button aria-pressed={hdlBeside} disabled={!hdlBeside && (isGenerating || hdlState==="Checking HDL…")} onClick={toggleHdl}
                    title="View linked Verilog beside the graph"
                    className="flex items-center gap-2 text-cyan hover:underline disabled:opacity-50">
                    <Columns size={14}/>{hdlBeside ? "Hide HDL" : "Show HDL"}
                </button>}</div>}
            </div>

            {/* Content area */}
            <div className="flex-1 relative min-h-0">
                {activeTab === 'results-home' && <TestResults tests={tests} projectPath={projectPath} designKey={currentDesignKey}
                    openTab={openTab} suite={suite} selected={selectedResult} select={selectResult}/>}
                {/* Graph — always mounted, shown only on diagram tab */}
                <div
                    className="absolute inset-0"
                    style={{ display: activeTab === "diagram" ? "flex" : "none" }}
                >
                    <div ref={canvas} className="min-w-0 h-full overflow-hidden" style={{display:fullReport?"none":undefined,width:synthesisOpen?synthesisWidth+"%":split ? graphWidth+"%" : "100%"}}>
                    <Graph paths={timingPaths}
                        searchEntries={searchEntries} beforeInsert={beforeInsert}
                        nodes={nodes}
                        edges={edges}
                        setNodes={setNodes}
                        setEdges={setEdges}
                        onNodesChange={onNodesChange}
                        onEdgesChange={onEdgesChange}
                        onConnect={onConnect}
                        onDrop={onDrop}
                        onDragOver={onDragOver}
                        onNodeDragStart={onNodeDragStart}
                        onNodeDragStop={onNodeDragStop}
                        hdlState={hdlState} generateHDL={split ? refreshHdl : generateHDL}
                        moduleName={moduleName}
                        setModuleName={setModuleName}
                        isGenerating={isGenerating}
                        hierarchyPath={hierarchyPath}
                        breadCrumbs={breadCrumbs}
                        removeBreadCrumb={removeBreadCrumb}
                    />
                    </div>
                    {synthesisOpen && !expanded && <PaneDivider label="Resize graph and synthesis" width={synthesisWidth} resize={resizeSynthesis}/>}
                    <aside aria-label="Synthesis report" hidden={!synthesisOpen} className="min-w-0 flex-1 overflow-hidden bg-panel"
                        onKeyDown={event=>event.stopPropagation()}>
                        <div className="flex h-full flex-col">
                            <div className="flex shrink-0 items-center gap-3 border-b border-border px-3 py-2 text-xs">
                                <strong className="mr-auto">Synthesis</strong>
                                <button className="flex items-center gap-2 text-cyan" onClick={()=>setExpanded(v=>!v)}
                                    aria-label={expanded?'Show graph beside synthesis':'Expand synthesis report'}>
                                    {expanded?<Minimize2 size={15}/>:<Maximize2 size={15}/>}
                                    {expanded?'Show graph':'Expand'}
                                </button>
                                <button aria-label="Close synthesis" onClick={closeSynthesis}><X size={16}/></button>
                            </div>
                            <SynthesisPanel active={synthesisOpen} module={synthesisRoot} highlight={highlight} show={show}/>
                        </div>
                    </aside>
                    {split && <>
                        <PaneDivider width={graphWidth} resize={resizeGraph}/>
                        <section aria-label="Linked HDL" className="flex min-w-0 flex-1 flex-col overflow-hidden bg-[var(--canvas)]"
                            onKeyDown={event=>event.stopPropagation()}>
                            <LinkedHdl status={hdlState} files={traceFiles} selection={selected.length===1 ? origin : undefined}
                                show={show} label={label} generating={isGenerating} refresh={refreshHdl}/>
                        </section>
                    </>}
                </div>

                {/* Non-diagram tabs */}
                {tabs.filter(t => t.id !== "diagram").map(tab => {
                    if (tab.kind === 'saved-run') return <div key={tab.id} className="absolute inset-0" style={{display: activeTab === tab.id ? 'block' : 'none'}}>
                        <SavedRunViewer title={tab.label} designKey={currentDesignKey} run={tab.run} path={tab.path} openTab={openTab} inspect={inspectCapture} />
                    </div>;
                    // Keep waveform viewport dimensions stable while switching tabs.
                    if (tab.kind === "vcd") return <div key={tab.id} className="absolute inset-0" style={{visibility: activeTab === tab.id ? "visible" : "hidden", pointerEvents: activeTab === tab.id ? "auto" : "none"}}>
                        <VcdViewer key={tab.content} content={tab.content} />
                    </div>;
                    if (tab.kind === "capture") return <div key={tab.id} className="absolute inset-0" style={{display: activeTab === tab.id ? "block" : "none"}}>
                        <ScriptCaptureViewer designKey={currentDesignKey} source={tab.label.replace(/ · (saved )?captures$/, "")} showGraph={showCaptureGraph} captures={tab.captures} inspection={captureInspection} onInspect={inspectCapture} />
                    </div>;
                    if (tab.kind === "hdl") {
                        if (tab.file.trace && !tab.filePath) return activeTab === tab.id ?
                            <div key={tab.id} className="absolute inset-0 flex flex-col">
                                <RtlEditor file={tab.file} files={traceFiles} show={show} label={label}
                                    open={openRtl} focus={focus?.file === tab.file ? focus.path : undefined} />
                            </div> : null;
                        const match = projectPath && tab.filePath && !tab.dirty && traceFiles.find(file =>
                            tab.filePath?.replaceAll("\\", "/") === (file.exportDir ?? generatedDirectory(projectPath)) + "/" + file.fileName &&
                            file.fileContent === tab.file.fileContent);
                        const writable = Boolean(tab.filePath && tab.readOnly !== true && window.electronAPI);
                        return (
                            <div
                                key={tab.id}
                                className="absolute inset-0"
                                style={{ display: activeTab === tab.id ? "flex" : "none", flexDirection: "column" }}
                                onKeyDown={e => {
                                    if (writable && (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
                                        e.preventDefault();
                                        void saveFileTab(tab);
                                    }
                                    e.stopPropagation();
                                }}
                                onKeyUp={e => e.stopPropagation()}
                            >
                                <div className="flex flex-shrink-0 items-center gap-3 border-b border-border bg-[var(--surface)] px-3 py-1.5">
                                    <span className="min-w-0 flex-1 truncate font-mono text-xs text-gray-500" title={tab.filePath ?? "Generated artifact"}>
                                        {tab.filePath ?? "Generated artifact · read only"}
                                    </span>
                                    {match && <button className="text-cyan" onClick={() => openRtl(match)}>Trace blocks</button>}
                                    {tab.dirty && <span className="text-xs text-amber-400">Unsaved</span>}
                                    {writable && <button onClick={() => void saveFileTab(tab)} disabled={!tab.dirty}
                                        className="flex items-center gap-1.5 rounded border border-border px-2 py-1 text-xs text-gray-300 hover:border-cyan/40 hover:text-cyan disabled:opacity-35"
                                        title="Save file (Ctrl/Cmd+S)">
                                        <Save className="h-3 w-3" /> Save
                                    </button>}
                                </div>
                                <Editor
                                    height="calc(100% - 37px)"
                                    language={monacoLang(tab.file.fileName)}
                                    theme={theme === "dark" ? "vs-dark" : "light"}
                                    value={tab.file.fileContent}
                                    onChange={value => {
                                        if (!writable) return;
                                        setTabs(current => current.map(item => item.id === tab.id && item.kind === "hdl"
                                            ? {...item, file: {...item.file, fileContent: value ?? ""}, dirty: true}
                                            : item));
                                    }}
                                    options={{ readOnly: !writable, minimap: { enabled: false }, fontSize: 13, padding: {top: 16}, scrollBeyondLastLine: false, fontFamily: "'JetBrains Mono', monospace", lineNumbers: "on" }}
                                />
                            </div>
                        );
                    }

                    if (tab.kind === "waveform") {
                        return (
                            <div
                                key={tab.id}
                                className="absolute inset-0"
                                style={{ display: activeTab === tab.id ? "flex" : "none", flexDirection: "column" }}
                            >
                                <WaveformViewer batchResult={tab.batchResult} />
                            </div>
                        );
                    }

                    if (tab.kind === "plot") {
                        return (
                            <div
                                key={tab.id}
                                className="absolute inset-0 flex flex-col"
                                style={{ display: activeTab === tab.id ? "flex" : "none" }}
                            >
                                <PlotPane plots={tab.plots} testName={tab.testName} />
                            </div>
                        );
                    }

                    if (tab.kind === "test") {
                        // Get latest test state from tests array
                        const liveTest = tests.find(t => t.id === tab.id);
                        if (!liveTest) return null;
                        return (
                            <div
                                key={tab.id}
                                className="absolute inset-0 flex flex-col"
                                style={{ display: activeTab === tab.id ? "flex" : "none" }}
                            >
                                <div className="script-toolbar flex-shrink-0 flex flex-wrap items-center gap-2 px-3 py-2 border-b border-border bg-[var(--surface)]">
                                    <input
                                        aria-label="Testbench name"
                                        value={liveTest.name}
                                        onChange={e => setTests(prev => prev.map(t => t.id === liveTest.id ? { ...t, name: e.target.value.replace(/[^a-zA-Z0-9_]/g, "") } : t))}
                                        className="w-36 min-w-0 text-[10px] font-mono bg-transparent text-gray-300 border-none outline-none focus:text-white"
                                        spellCheck={false}
                                    />
                                    <span className="text-[8px] text-gray-700">.py</span>
                                    <div className="flex-1" />
                                    {/* Quiet mode toggle */}
                                    {!!liveTest.captures?.length && <button className="rounded border border-border px-2 py-1 text-xs text-[var(--text)]" onClick={() => {
                                        openTab({id: `capture-${liveTest.id}`, kind: "capture", label: `${liveTest.name} · captures`, captures: liveTest.captures!});
                                        inspectCapture({capture: liveTest.captures![0], index: 0, source:liveTest.name});
                                    }}>Inspect captures</button>}
                                    <label className="flex items-center gap-1 text-xs text-[var(--text)]">
                                        <input type="checkbox" checked={!liveTest.quiet} onChange={event => setTests(prev => prev.map(t => t.id === liveTest.id ? {...t, quiet: !event.target.checked} : t))} />Open plots
                                    </label>
                                    {/* View plots button — shown when plots exist */}
                                    {liveTest.plots && liveTest.plots.length > 0 && (
                                        <button
                                            onClick={() => openTab({ id: `plot-${liveTest.id}`, kind: "plot", label: `${liveTest.name} · plots`, plots: liveTest.plots!, testName: liveTest.name })}
                                            className="flex items-center gap-1 px-2 py-1 rounded-sm bg-white/[0.04] border border-border text-gray-400 text-[9px] hover:text-gray-200 hover:border-gray-600 transition-colors"
                                        >
                                            <BarChart2 className="w-3 h-3" />
                                            Plots
                                        </button>
                                    )}
                                    {liveTest.status !== "idle" && liveTest.status !== "running" && (
                                        <span className={`text-[8px] font-bold uppercase tracking-widest px-1.5 py-0.5 rounded-sm ${
                                            liveTest.status === "pass" ? "text-emerald-400 bg-emerald-900/30 border border-emerald-700/40"
                                            : "text-red-400 bg-red-900/30 border border-red-700/40"
                                        }`}>{scriptOutcome(liveTest.status).label}</span>
                                    )}
                                    {liveTest.clocks !== null && (
                                        <span className="text-[8px] text-gray-600 font-mono">{liveTest.clocks} clk</span>
                                    )}
                                    <button
                                        onClick={() => runSelectedTest(liveTest)}
                                        disabled={!!suite.activity || liveTest.status === "running"}
                                        aria-label="Run Python script" title="Run Python testbench (Ctrl/Cmd+Enter)"
                                        aria-keyshortcuts="Control+Enter Meta+Enter"
                                        className="flex items-center gap-1.5 px-2.5 py-1 rounded-sm bg-cyan/10 border border-cyan/30 text-cyan text-[9px] font-bold uppercase tracking-widest hover:bg-cyan/20 transition-colors disabled:opacity-40"
                                    >
                                        <Play className="w-3 h-3" />
                                        {liveTest.status === "running" ? "Running…" : "Run"}
                                    </button>
                                </div>

                                {/* Monaco editor — stop keyboard events from bubbling to ReactFlow */}
                                <div className="flex-1 min-h-0" onKeyDownCapture={event=>{
                                    if ((event.ctrlKey || event.metaKey) && event.key==="Enter") {
                                        event.preventDefault();
                                        event.stopPropagation();
                                        if (!event.repeat && liveTest.status!=="running") void runSelectedTest(liveTest);
                                    }
                                }} onKeyDown={e => e.stopPropagation()} onKeyUp={e => e.stopPropagation()}>
                                    <Editor
                                        height="100%"
                                        language="python"
                                        theme={theme === "dark" ? "vs-dark" : "light"}
                                        value={liveTest.script}
                                        onChange={v => updateTestScript(liveTest.id, v ?? "")}
                                        options={{ minimap: { enabled: false }, fontSize: 13, padding: {top: 16}, scrollBeyondLastLine: false, fontFamily: "'JetBrains Mono', monospace", lineNumbers: "on" }}
                                    />
                                </div>
                                <div className="script-output shrink-0 max-h-[35%] overflow-auto border-t border-border">
                                {liveTest.console && <pre aria-label="Script console" className="max-h-40 shrink-0 overflow-auto border-b border-border p-3 text-xs text-[var(--text)]">{liveTest.console}</pre>}
                                {liveTest.errorMsg && (
                                    <div role="alert" className="max-h-48 overflow-auto flex-shrink-0 px-4 py-2 text-xs font-mono text-red-400 bg-red-900/10 border-b border-red-800/30 whitespace-pre-wrap">
                                        {liveTest.errorMsg}
                                    </div>
                                )}
                                {liveTest.metadata && Object.keys(liveTest.metadata).length > 0 && (
                                    <div className="flex-shrink-0 px-4 py-1.5 border-b border-border flex flex-wrap gap-x-4 gap-y-0.5">
                                        {Object.entries(liveTest.metadata).map(([k, v]) => (
                                            <span key={k} className="text-[8px] font-mono text-gray-500">
                                                <span className="text-gray-600">{k}:</span> {typeof v==="object" ? JSON.stringify(v) : String(v)}
                                            </span>
                                        ))}
                                    </div>
                                )}

                                <details className="run-details text-xs text-[var(--muted)]">
                                    <summary className="cursor-pointer px-3 py-2">Run details and exports</summary>
                                    <p className="px-3 py-2">Python runs with your machine permissions when you select Run. Captures come from the hardware simulator.</p>
                                {liveTest.status !== "idle" && <div role="status" aria-label="Script result" className="border-b border-border p-3 text-xs text-[var(--text)]">
                                    <strong>{scriptOutcome(liveTest.status).label}</strong><p className="mt-1">{scriptOutcome(liveTest.status).detail}</p>
                                </div>}
                                {liveTest.runFiles && <div className="flex flex-wrap items-center gap-2 border-b border-border p-2 text-xs text-[var(--text)]">
                                    <span className="break-all w-full">{liveTest.savedRunPath ? `Saved: ${liveTest.savedRunPath}` : "Unsaved run · results are in memory"}</span>
                                    {liveTest.storageError && <span role="alert">{liveTest.storageError}</span>}
                                    <button disabled={liveTest.status === "running" || !window.electronAPI?.saveScriptRun} className="rounded border border-border px-2 py-1" onClick={() => void saveScriptRun(liveTest)}>Save run folder…</button>
                                    {!window.electronAPI?.saveScriptRun && <span>Folder export requires the desktop app.</span>}
                                    {Object.entries(liveTest.runFiles).filter(([name]) => name.endsWith(".vcd")).map(([name, content]) => <span key={name} className="flex gap-2"><button className="rounded border border-border px-2 py-1" onClick={() => openTab({id: `vcd:${liveTest.id}:${name}`, kind: "vcd", label: `${liveTest.name} · ${name}`, content})}>Waveforms · {name}</button><button className="rounded border border-border px-2 py-1" onClick={() => {
                                        const url = URL.createObjectURL(new Blob([content], {type: "text/plain"}));
                                        const link = document.createElement("a"); link.href = url; link.download = name; link.click();
                                        setTimeout(() => URL.revokeObjectURL(url), 1000);
                                    }}>Download {name}</button></span>)}
                                </div>}
                                </details>
                                </div>
                            </div>
                        );
                    }

                    return null;
                })}
            </div>
        </div>
    );
};

export default CenterPane;
