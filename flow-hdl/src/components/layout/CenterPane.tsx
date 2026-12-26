import VectorWaveform from "../simulation/VectorWaveform.tsx";
import type {VectorPlayback} from "../simulation/useVectorWaveform.ts";
import {executeTest, type RunTest} from "../../lib/TestExecution.ts";
import {testQueue} from "../../lib/TestQueue.ts";
import {describeCase, type SweepResult, type SweepRow} from "../../lib/Sweep.ts";
import type {Simulator} from "../../lib/Cosimulation.ts";
import SynthesisPanel from '../flowgraph/SynthesisPanel.tsx';
import OpenDocs from "./OpenDocs.tsx";
import {isStandardModule} from "../../lib/LibraryOrganization.ts";
import AxiExport from "./AxiExport.tsx";
import {useTestSuite} from '../simulation/useTestSuite.ts';
import TestResults from '../simulation/TestResults.tsx';
import React, { useEffect, useRef, useState } from "react";
import {workspaceForTab, type Workspace} from "../../lib/Workspace.ts";
import TabContextMenu from './TabContextMenu.tsx';
import {useTheme} from "../../context/ThemeContext.tsx";
import { X, Play, BarChart2, Save, Columns, Maximize2, Minimize2 } from "lucide-react";
import PlotPane from "./PlotPane.tsx";
import Editor from "../CodeEditor.tsx";
import {generatedDirectory} from "../../lib/ProjectPaths.ts";
import RtlEditor from "./RtlEditor.tsx";
import LinkedHdl, {PaneDivider} from "./LinkedHdl.tsx";
import {useReactFlow} from "reactflow";
import type {TFileMeta} from "../../hooks/controls/FileManagerHooks.ts";
import {BreadCrumbs} from "../controls/BreadCrumbs.tsx";
import {inspectedLibrary} from "../../lib/LibrarySubsystem.ts";
import Graph from "../flowgraph/Graph.tsx";
import { TGraphProps } from "../../types/TGraphProps.ts";
import { TCenterTab } from "../../types/TCenterTab.ts";
import { TTest } from "../../types/TTest.ts";
import {emitter} from "../../events/Emitter.ts";
import {scriptOutcome} from "../../lib/ScriptOutcome.ts";
import ScriptCaptureViewer from "../simulation/ScriptCaptureViewer.tsx";
import VcdViewer from "../simulation/VcdViewer.tsx";
import SavedRunViewer from "../simulation/SavedRunViewer.tsx";
import type {CaptureInspection} from "../../lib/ScriptCapture.ts";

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
    playback:VectorPlayback | null
    subsystemPrefix:string | null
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
    runTest: RunTest
}

const CenterPane = ({
    playback, subsystemPrefix, hdlState, hdlBeside, setHdlBeside, refreshHdl, workspace, projectPath, traceFiles, traceRoot, showOrigin, synthesisRoot, synthesisOpen, closeSynthesis,
    selectedResult, selectResult, clearInspection, currentDesignKey, showCaptureGraph, captureInspection, inspectCapture,
    viewport, searchEntries, beforeInsert,
    tabs, setTabs, activeTab, setActiveTab, closeTab, openTab,
    tests, setTests, runTest, authorizeTests,
    // Graph props
    nodes, edges, setNodes, setEdges,
    onNodesChange, onEdgesChange, onConnect,
    onDrop, onDragOver, generateHDL, moduleName, setModuleName, levelParams, changeLevelParams, isGenerating,
    hierarchyPath, alignmentRequest, breadCrumbs, removeBreadCrumb, onNodeDragStart, onNodeDragStop,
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
    const [graphHeight,resizeHeight]=useState(60);
    const [synthesisWidth,resizeSynthesis]=useState(55);
    const [expanded,setExpanded]=useState(false);
    const [timingPaths,setTimingPaths]=useState<string[][]>([]);
    const highlight=React.useCallback((paths:string[][])=>{
        setTimingPaths(paths);
        if (paths.length) setExpanded(false);
    },[]);
    const fullReport=synthesisOpen && expanded;
    const sideBySide=split || (synthesisOpen && !expanded);
    const waveOpen = !!playback;
    // Keep the module path off the canvas when the waveform reduces graph height.
    const hierarchyNav = <BreadCrumbs key={hierarchyPath.join("/")} name={moduleName}
        rename={inspectedLibrary(breadCrumbs) ? undefined : setModuleName} breadCrumbs={breadCrumbs} removeBreadCrumb={removeBreadCrumb}/>;
    const hasSplit = synthesisOpen || waveOpen;
    const wasOpen=useRef(false);
    useEffect(()=>{
        if (!hasSplit && !wasOpen.current) return;
        wasOpen.current=hasSplit;
        if (!synthesisOpen) setExpanded(false);
        if (fullReport || activeTab!=='diagram') return;
        let frame=requestAnimationFrame(()=>{
            frame=requestAnimationFrame(()=>void fitView({padding:0.12,minZoom:0.01,maxZoom:1.3}));
        });
        return ()=>cancelAnimationFrame(frame);
    },[hasSplit,synthesisOpen,fullReport,activeTab,fitView]);
    const canvas = useRef<HTMLDivElement>(null);
    // Keep the inspected block visible across window and divider resizes.
    const selectedId = selected.length===1 ? selected[0].id : undefined;
    useEffect(() => {
        const graph = canvas.current?.querySelector(".react-flow");
        if ((!sideBySide && !waveOpen) || !graph) return;
        let frame = 0;
        let initial = true;
        const observer = new ResizeObserver(() => {
            if (initial) {initial=false; return;}
            cancelAnimationFrame(frame);
            frame = requestAnimationFrame(() => {
                void fitView({nodes:sideBySide && selectedId ? [{id:selectedId}] : undefined, padding:sideBySide && selectedId ? 0.85 : 0.12,
                    minZoom:0.01,maxZoom:1.4});
            });
        });
        observer.observe(graph);
        return () => {observer.disconnect(); cancelAnimationFrame(frame);};
    }, [sideBySide,waveOpen,selectedId,fitView]);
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
    const live = useRef<{projectPath: string | null; currentDesignKey: string; tests: TTest[]} | null>(null);
    React.useLayoutEffect(() => {
        live.current = {projectPath, currentDesignKey, tests};
        return () => { live.current = null; };
    }, [projectPath, currentDesignKey, tests]);

    const saveFileTab = async (tab: Extract<TCenterTab, {kind: "hdl"}>) => {
        if (!tab.filePath || tab.readOnly || !window.electronAPI) return;
        try {
            await window.electronAPI.writeFile(tab.filePath, tab.file.fileContent);
            emitter.emit('project_files_changed');
            // A later edit or a reopened tab must keep its own dirty state.
            setTabs(current => current.map(item => item === tab ? {...item, dirty: false} : item));
            emitter.emit("toast", {message: `Saved ${tab.label}`, type: "success"});
        } catch (error) {
            emitter.emit("toast", {message: `Could not save ${tab.label}: ${String(error)}`, type: "error"});
        }
    };

    const updateTestScript = (id: string, script: string) => {
        // The run in progress belongs to the previous script.
        if (tests.some(t => t.id === id && t.status === "running")) void testQueue.stop([id]).catch(() => {});
        setTests(prev => prev.map(t => t.id === id ? { ...t, script, status: "idle", meta:undefined, metadata:null, clocks:null, console: undefined, errorMsg: null, plots: null, captures: undefined, sweep: undefined, runFiles: undefined, savedRunPath: undefined, storageError: undefined } : t));
    };

    const [tabMenu,setTabMenu]=useState<{id:string;x:number;y:number}|null>(null);
    const dismissTabMenu=React.useCallback(()=>setTabMenu(null),[]);
    const running=useRef(new Set<string>());
    const runSelectedTest = async (test: TTest, {summary: fromSummary = false, simulator, coverage}: {summary?: boolean; simulator?: Simulator; coverage?: boolean} = {}):Promise<TTest|undefined> => {
        if (!fromSummary && suite.locked.current) return;
        if (running.current.has(test.id)) return;
        const isCurrent = () => {
            const context = live.current;
            return context?.projectPath === projectPath && context.currentDesignKey === currentDesignKey &&
                context.tests.some(item => item.id === test.id && item.script === test.script);
        };
        if (!fromSummary) testQueue.begin(test.id);
        if ((!fromSummary && !await authorizeTests()) || !isCurrent() || running.current.has(test.id)) return;
        running.current.add(test.id);
        try {
            const previous=tabs.filter((tab):tab is Extract<TCenterTab,{kind:'saved-run'}> =>
                tab.kind==='saved-run' && tab.run.testId===test.id);
            if (captureInspection && (test.captures?.includes(captureInspection.capture) ||
                previous.some(tab=>tab.run.captures.includes(captureInspection.capture)))) clearInspection();
            setTabs(prev=>prev.filter(tab=>tab.id!=='plot-'+test.id && tab.id!=='capture-'+test.id &&
                !tab.id.startsWith('vcd:'+test.id+':') && !tab.id.startsWith('plot-'+test.id+':') && !tab.id.startsWith('capture-'+test.id+':') && !previous.some(old=>tab.id===old.id || tab.id.startsWith(old.path+':'))));
            setTests(prev => prev.map(t => t.id === test.id ? { ...t, status: "running", plots:null, captures:undefined, sweep:undefined, runFiles:undefined, meta:undefined, metadata:null, clocks:null, errorMsg:null, console:undefined, storageError:undefined } : t));
            const completed = await executeTest(test, projectPath, currentDesignKey, runTest,
                {owner: test.id, simulator, coverage, update: suite.report(test.id, false)}, isCurrent);
            if (!completed || !isCurrent()) return;
            const {plots, storageError} = completed
            setTests(prev=>prev.map(t=>t.id===test.id ? {...completed,name:t.name} : t));
            // Open plot tab if plots returned and not in quiet mode
            if (!fromSummary && completed.status === "pass" && !storageError && plots && plots.length > 0 && !test.quiet) {
                const plotTabId = `plot-${test.id}`;
                openTab({ id: plotTabId, kind: "plot", label: `${test.name} · plots`, plots, testName: test.name });
            }
            return completed;
        } catch (error) {
            if (isCurrent()) setTests(items=>items.map(item=>item.id===test.id && item.status==='running'
                ? {...item,status:'error',errorMsg:String(error)} : item));
        } finally {
            running.current.delete(test.id);
            if (!fromSummary) suite.clear(test.id);
            if (live.current && !isCurrent()) setTests(items => items.map(item =>
                item.id === test.id && item.status === 'running' ? {...item, status: 'idle'} : item));
        }
    };

    const suite=useTestSuite(tests,projectPath,currentDesignKey,setTests,authorizeTests,runSelectedTest);

    // Sweeps keep outcomes only. Run one case again to record its signals, and show it on the graph.
    const [openingCase, setOpeningCase] = useState<{test: string; index: number}>();
    const openCase = async (test: TTest, sweep: SweepResult, row: SweepRow) => {
        const owner = "case:" + test.id;
        testQueue.begin(owner);
        if (openingCase || !await authorizeTests()) return;
        setOpeningCase({test: test.id, index: row.index});
        try {
            const result = await runTest(test.script, {owner, case: {index: row.index, total: sweep.total, values: row.values}});
            const context = live.current;
            if (result.stopped || context?.projectPath !== projectPath || context.currentDesignKey !== currentDesignKey) return;
            const label = `${test.name} · ${describeCase(sweep.names, row)}`;
            const id = `${test.id}:${row.index}`;
            if (result.plots?.length) openTab({id: `plot-${id}`, kind: "plot", label: `${label} · plots`, plots: result.plots, testName: label});
            for (const [name, content] of Object.entries(result.runFiles ?? {}).filter(([name]) => name.endsWith(".vcd")))
                openTab({id: `vcd:${id}:${name}`, kind: "vcd", label: `${label} · ${name}`, content});
            if (result.captures?.length) {
                const difference = row.rtl?.mismatch;
                const at = Math.max(0, result.captures.findIndex(capture => capture.id === difference?.capture));
                openTab({id: `capture-${id}`, kind: "capture", label: `${label} · captures`, captures: result.captures});
                inspectCapture({capture: result.captures[at], index: difference ? difference.sample - 1 : 0, source: label});
                if (result.pass !== (row.status === "pass")) emitter.emit("toast", {type: "info", message: `${label} gave a different outcome this time. Its script may depend on something other than the sweep values.`});
            } else if (!result.pass) {
                emitter.emit("toast", {type: "error", message: `${label}: ${result.error?.trim().split("\n").at(-1) ?? "no signals recorded"}`});
            }
        } finally { setOpeningCase(undefined); }
    };
    const stopCase = () => {
        if (openingCase) void testQueue.stop(["case:" + openingCase.test]).catch(error => emitter.emit("toast", {type: "error", message: String(error)}));
    };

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
                {waveOpen && <div className="wave-hierarchy min-w-0 flex-1 self-center">{hierarchyNav}</div>}
                {workspace==="graph" && <div className="sticky right-0 ml-auto flex shrink-0 items-center gap-3 bg-panel px-3 py-1.5 text-xs">
                    <span role="status" aria-label="HDL status"
                        title={hdlState==="HDL up to date" ? "The loaded Verilog matches this graph. Simulation uses the current graph independently." : "Simulation uses the current graph. Export HDL to get matching Verilog files."}
                        className={hdlState==="HDL up to date" ? "text-[var(--wave)]" : hdlState==="HDL not generated" ? "text-[var(--muted)]" : "text-amber-500"}>
                        {hdlState}{hdlState==="HDL up to date" && !projectPath && " · in memory"}
                    </span>
                    {activeTab==="diagram" && isStandardModule(moduleName) && <OpenDocs id={moduleName}/>}
                    {activeTab==="diagram" && moduleName==="difi_core" && <AxiExport moduleName={moduleName} levelParams={levelParams} nodes={nodes} edges={edges}/>}
                    {activeTab==="diagram" && <button aria-pressed={hdlBeside} disabled={!hdlBeside && (isGenerating || hdlState==="Checking HDL…")} onClick={toggleHdl}
                    title="View linked Verilog beside the graph"
                    className="flex items-center gap-2 text-cyan hover:underline disabled:opacity-50">
                    <Columns size={14}/>{hdlBeside ? "Hide HDL" : "Show HDL"}
                </button>}</div>}
            </div>

            {/* Content area */}
            <div className="flex-1 relative min-h-0">
                {activeTab === 'results-home' && <TestResults tests={tests} projectPath={projectPath} designKey={currentDesignKey}
                    openTab={openTab} suite={suite} selected={selectedResult} select={selectResult} openCase={openCase} stopCase={stopCase} opening={openingCase}/>}
                {/* Graph — always mounted, shown only on diagram tab */}
                <div
                    className="absolute inset-0 flex-col"
                    style={{ display: activeTab === "diagram" ? "flex" : "none" }}
                >
                    <div className="flex min-h-0 flex-1">
                    <div ref={canvas} className="min-w-0 h-full overflow-hidden" style={{display:fullReport?"none":undefined,width:synthesisOpen?synthesisWidth+"%":split ? graphWidth+"%" : "100%"}}>
                    <Graph paths={timingPaths} viewport={viewport}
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
                        hierarchyNav={waveOpen ? null : hierarchyNav}
                        isGenerating={isGenerating} levelParams={levelParams} changeLevelParams={changeLevelParams}
                        hierarchyPath={hierarchyPath}
                        alignmentRequest={alignmentRequest}
                        breadCrumbs={breadCrumbs}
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
                    {playback && <>
                        <PaneDivider horizontal label="Resize graph and waveform" width={graphHeight} resize={resizeHeight}/>
                        <div className="min-h-0 shrink-0" style={{height:(100-graphHeight)+"%"}}>
                            <VectorWaveform playback={playback} prefix={subsystemPrefix}/>
                        </div>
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
                                            liveTest.status === "pass" ? "text-[var(--wave)] border border-current"
                                            : liveTest.status === "stopped" ? "text-[var(--muted)]"
                                            : "test-failure border border-current"
                                        }`}>{scriptOutcome(liveTest.status).label}</span>
                                    )}
                                    {liveTest.clocks !== null && (
                                        <span className="text-[8px] text-gray-600 font-mono">{liveTest.clocks} clk</span>
                                    )}
                                    {liveTest.status === "running" && !suite.active && <button className="settings-button"
                                        onClick={() => void testQueue.stop([liveTest.id]).catch(error => emitter.emit("toast", {type: "error", message: String(error)}))}>Stop</button>}
                                    <button
                                        onClick={() => runSelectedTest(liveTest)}
                                        disabled={!!suite.active || liveTest.status === "running"}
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
                                    <div role="alert" className="max-h-48 overflow-auto flex-shrink-0 px-4 py-2 text-xs font-mono text-[var(--danger)] border-b border-border whitespace-pre-wrap">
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
                                    <strong className={liveTest.status==='fail' || liveTest.status==='error' ? 'test-failure' : undefined}>{scriptOutcome(liveTest.status).label}</strong><p className="mt-1">{scriptOutcome(liveTest.status).detail}</p>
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
