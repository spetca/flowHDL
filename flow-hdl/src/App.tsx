import {acceptedOffsets} from "./lib/Alignment.ts";
import {editBlock} from "./lib/TypePropagation.ts";
import {displayWires} from "./lib/WireDisplay.ts";
import {isStandardModule, starterExamples} from './lib/LibraryOrganization.ts';
import {readVectorSets,type VectorSet} from "./lib/VectorSets.ts";
import CaptureTimeline from "./components/simulation/CaptureTimeline.tsx";
import {hdlStatus} from './lib/HdlStatus.ts';
import {storeTestRun} from './lib/StoreTestRun.ts';
import React, { useCallback, useEffect, useRef, useState } from "react";
import {DeletionCheckpoint} from './lib/DeletionCheckpoint.ts';
import { subsystemPrefix as hierarchyPrefix } from "./lib/HierarchyIdentity.ts";
import {detachLibraryInstance, inspectedLibrary} from "./lib/LibrarySubsystem.ts";
import { ReactFlowProvider } from "reactflow";
import { graphHooks } from "./hooks/flowgraph/GraphHooks.ts";
import { fileManagerHooks } from "./hooks/controls/FileManagerHooks.ts";
import catalog from 'virtual:example-layouts';
import { loadModuleConfig, moduleHooks } from "./hooks/controls/ModuleHooks.ts";
import { breadCrumbHooks } from "./hooks/controls/BreadCrumbHooks.ts";
import { blockHooks } from "./hooks/controls/BlockHooks.ts";
import { TReactFlowNode } from "./types/TReactFlowNode.ts";
import Toast from "./components/general/Toast.tsx";
import { simulationHooks, sanitizeIdentifier } from "./hooks/simulation/SimulationHooks.ts";
import { emitter } from "./events/Emitter.ts";
import { EdgeDisplayProvider } from "./context/EdgeDisplayContext.tsx";
import {useVectorWaveform} from "./components/simulation/useVectorWaveform.ts";
import {workspaceForTab, type Workspace} from './lib/Workspace.ts';
import {experimentStarter} from './lib/ExperimentScript.ts';
import {Workflow, FlaskConical, BarChart2, PanelLeft, Cpu, ListOrdered} from 'lucide-react';
import Navbar from "./components/layout/Navbar.tsx";
import LeftPanel from "./components/layout/LeftPanel.tsx";
import CenterPane from "./components/layout/CenterPane.tsx";
import RightPanel from "./components/layout/RightPanel.tsx";
import {terminalSignals} from "./lib/TerminalSignals.ts";
import ProjectChangeNotice from "./components/layout/ProjectChangeNotice.tsx";
import BackendLogPanel from "./components/layout/BackendLogPanel.tsx";
import SettingsModal from "./components/layout/SettingsModal.tsx";
import { TCenterTab } from "./types/TCenterTab.ts";
import { TTest } from "./types/TTest.ts";
import {designDigest, digest} from "./lib/RtlTrace.ts";
import { bindParameters, releaseParameter } from "./lib/SubsystemParameters.ts";
import type { TParam } from "./types/TBlockProps.ts";
import { getFlowGraphJson } from "./lib/ModuleGeneration.ts";
import WelcomeScreen from "./components/layout/WelcomeScreen.tsx";
import {restoreProjectTests} from "./lib/ProjectTests.ts";
import { useUndoRedo, type LevelParameterState } from "./hooks/flowgraph/UndoRedoHooks.ts";
import { createFlowProject } from "./lib/FlowFormat.ts";
import {useProjectPersistence} from "./hooks/controls/ProjectPersistence.ts";
import {chooseProject, createProject, prepareProject, rememberProject, useProjectNavigation, type Navigate, type OpenProject} from "./hooks/flowgraph/GraphIOHooks.ts";
import type {TNodeUpdatePayload} from "./types/TNodeUpdatePayload.ts";
import {useGraphPreflight} from "./hooks/flowgraph/GraphPreflightHooks.ts";
import GeneratorDialog from "./components/flowgraph/GeneratorDialog.tsx";
import {captureDesignKey, captureSnapshot, type CaptureInspection} from "./lib/ScriptCapture.ts";
import {hardwareModule} from "./lib/HardwareGraph.ts";
import {validateLibraryReplacement} from "./lib/LibraryRegeneration.ts";
import {commitHierarchy} from "./lib/HierarchyEditing.ts";
import type {TModuleGraph} from "./types/TModuleConfig.ts";
import {API_BASE} from "./lib/ApiBase.ts";
import {formatApiError} from "./lib/ApiDiagnostics.ts";



function layoutKey(nodes:TModuleGraph['nodes'], edges:TModuleGraph['edges']):unknown[] {
    return [
        nodes.map(n => [n.position,n.style,n.data.graph && layoutKey(n.data.graph.nodes,n.data.graph.edges)]),
        edges.map(w => [w.data?.centerX,w.data?.centerY]),
    ];
}

function App() {
    const {session, navigate} = useProjectNavigation();
    // A reload replaces graph state and test permissions. Keep the shell that made the edit alive.
    const [panel, setPanel] = useState<React.ComponentProps<typeof BackendLogPanel> | null>(null);
    // Library imports are application state. Everything from the canvas to a
    // running simulation belongs to one mounted project, even for identical files.
    const blocks = blockHooks();
    const library = moduleHooks(!!session.project);
    useEffect(() => {
        if (!session.project) return window.electronAPI?.onBeforeClose(async () => true);
    }, [session.project]);
    if (session.project) return <div className="w-screen h-screen flex flex-col bg-[var(--canvas)] overflow-hidden">
        <Editor key={session.id} project={session.project} navigate={navigate}
            blocks={blocks} library={library} setPanel={setPanel} />
        {panel && <BackendLogPanel key={panel.project ?? "unsaved"} {...panel}/>}
    </div>;

    const modules = catalog.filter(m => isStandardModule(m.id));
    const examples = import.meta.env.DEV && import.meta.env.VITE_FLOW_ALL_EXAMPLES==='1'
        ? catalog : catalog.filter(m=>starterExamples.includes(m.name));
    const open = (path: string, content?: string) => navigate(async () =>
        prepareProject(path, content ?? await window.electronAPI!.readFile(path)));
    return <WelcomeScreen
        onNew={async (name, parent) => { await navigate(() => createProject(name, parent)); }}
        onOpen={() => chooseProject(open)}
        examples={examples}
        modules={modules}
        onExample={async (index, standalone) => {
            await navigate(async () => {
                const config = await loadModuleConfig((standalone ? modules : examples)[index]);
                const name = config.name ?? "top_module";
                return {path: null, example: name, tests: restoreProjectTests(config.tests ?? []),
                    document: createFlowProject(name, config.graph.nodes, config.graph.edges, {
                        params: config.params, vectorSets: config.simState?.vectorSets,
                    })};
            });
        }}
        onOpenRecent={async path => { await open(path); }}
    />;
}

const NO_PARAMS: TParam[] = [];

type EditorProps = {
    project: OpenProject;
    navigate: Navigate;
    setPanel: (panel: React.ComponentProps<typeof BackendLogPanel> | null) => void;
    blocks: ReturnType<typeof blockHooks>;
    library: ReturnType<typeof moduleHooks>;
};

function Editor({project, navigate, blocks, library, setPanel}: EditorProps) {
    const {blockDescriptors} = blocks;
    const {moduleDescriptors, importModuleFromFile} = library;
    const sim = "simState" in project.document ? project.document.simState : undefined;
    const [explorerOpen, setExplorerOpen] = useState(project.view?.explorer ?? true);
    const viewport = useRef(project.view?.viewport);
    const [synthesisExplorer, setSynthesisExplorer] = useState(false);
    const [hdlBeside, setHdlBeside] = useState(false);
    const [rightOpen, setRightOpen] = useState(project.view?.library ?? true);
    const pendingTrust = useRef(project.source && project.tests.length ? {file:project.source} : null)
    const authorizeTests = useCallback(async () => {
        const pending = pendingTrust.current
        if (!pending) return true
        const accepted = await window.electronAPI?.confirm(
            'Run Python testbenches from ' + pending.file + '? They run with your account’s permissions. Only continue if you trust this project.')
        if (!accepted || pending !== pendingTrust.current) return false
        pendingTrust.current = null
        return true
    }, [])
    const [projectPath, setProjectPath] = useState(project.path);
    const example = projectPath ? undefined : project.example;
    const saving = useRef(false);
    const [showSettings, setShowSettings] = useState(false);

    // Center tabs
    const [centerTabs, setCenterTabs] = useState<TCenterTab[]>([
        { id: "diagram", kind: "diagram", label: "Flowgraph" },
    ]);
    const [selectedResult,selectResult]=useState('');
    const [activeCenterTab, setActiveCenterTab] = useState("diagram");

    const openCenterTab = useCallback((tab: TCenterTab) => {
        setCenterTabs(prev => {
            const exists = prev.find(t => t.id === tab.id);
            if (exists?.kind === "hdl" && exists.dirty) return prev;
            return exists ? prev.map(t => t.id === tab.id ? tab : t) : [...prev, tab];
        });
        setActiveCenterTab(tab.id);
    }, []);

    const closeCenterTab = useCallback((id: string) => {
        if(id==='diagram') return;
        const tab = centerTabs.find(item => item.id === id);
        if (tab?.kind === "hdl" && tab.dirty && !window.confirm(`Close ${tab.label} without saving?`)) return;
        setCenterTabs(prev => {
            const next = prev.filter(t => t.id !== id);
            return next.length > 0 ? next : [{ id: "diagram", kind: "diagram", label: "Flowgraph" }];
        });
        setActiveCenterTab(prev => prev === id ? (workspaceForTab(tab) === 'results' ? 'results-home' : 'diagram') : prev);
    }, [centerTabs]);

    // Tests state (lifted so LeftPanel tree and CenterPane editor share it)
    const [tests, setTests] = useState<TTest[]>(project.tests);
    const [captureInspection, setCaptureInspection] = useState<CaptureInspection | null>(null);
    // Sim vector inputs (lifted so they persist across tab switches and are saved to project)
    const [graphMode,setGraphMode] = useState<'graph'|'vectors'|'synthesis'>('graph');
    const [vectorSets,setVectorSets]=useState<VectorSet[]>(() => readVectorSets(sim?.vectorSets));
    const [signalUnits,setSignalUnits] = useState(sim?.signalUnits === true);
    const [vectorInputs, setVectorInputs] = useState<Record<string, string>>(sim?.vectorInputs ?? {});
    const [selectedProbeIds, setSelectedProbeIds] = useState<string[]>(sim?.selectedProbeIds ?? []);

    const {
        nodes, edges, setNodes, setEdges,
        onNodesChange, onEdgesChange, onConnect,
        onDrop, onDragOver,
        moduleName, setModuleName, designParams, setDesignParams,
    } = graphHooks(project.document);

    const levelRef = useRef<LevelParameterState>({params: designParams, set: setDesignParams});
    const { pushSnapshot, undo, redo, canUndo, canRedo, clearHistory } = useUndoRedo(
        setNodes as any,
        setEdges,
        levelRef,
    );

    // Stable refs so callbacks always see current nodes/edges without re-registering
    const nodesRef = useRef(nodes);
    const edgesRef = useRef(edges);
    nodesRef.current = nodes;
    edgesRef.current = edges;

    // Wrap handlers to push history before each significant change
    const deletionCheckpoint = useRef(new DeletionCheckpoint());
    const onNodesChangeWithHistory = useCallback((changes: any[]) => {
        if (changes.some((c: any) => c.type === 'remove')) deletionCheckpoint.current.capture(() => pushSnapshot(nodesRef.current, edgesRef.current));
        onNodesChange(changes);
    }, [onNodesChange, pushSnapshot]);

    const onEdgesChangeWithHistory = useCallback((changes: any[]) => {
        if (changes.some((c: any) => c.type === 'remove')) deletionCheckpoint.current.capture(() => pushSnapshot(nodesRef.current, edgesRef.current));
        onEdgesChange(changes);
    }, [onEdgesChange, pushSnapshot]);

    const onConnectWithHistory = useCallback((connection: any) => {
        pushSnapshot(nodesRef.current, edgesRef.current);
        onConnect(connection);
    }, [onConnect, pushSnapshot]);

    const onDropWithHistory = useCallback((e: any) => {
        pushSnapshot(nodesRef.current, edgesRef.current);
        onDrop(e);
    }, [onDrop, pushSnapshot]);

    // Push snapshot BEFORE drag starts (captures pre-move state to restore to)
    const onNodeDragStart = useCallback(() => {
        pushSnapshot(nodesRef.current, edgesRef.current);
    }, [pushSnapshot]);

    useEffect(() => {
        const snapshot = () => pushSnapshot(nodesRef.current, edgesRef.current);
        const update = ({id, patch}: TNodeUpdatePayload) => {
            const current = nodesRef.current.find(node => node.id === id);
            if (!current || libraryReadOnlyRef.current) return;
            snapshot();
            setNodes(nodes => editBlock({nodes: nodes as TReactFlowNode[], edges: edgesRef.current}, id, patch) as typeof nodes);
            const removedInputs = current.data.inputPorts.filter(p => patch.inputPorts && !patch.inputPorts.some(port => port.id === p.id));
            const removedOutputs = current.data.outputPorts.filter(p => patch.outputPorts && !patch.outputPorts.some(port => port.id === p.id));
            if (removedInputs.length || removedOutputs.length) {
                setEdges(edges => edges.filter(edge =>
                    !(edge.target === id && removedInputs.some(p => p.id === edge.targetHandle)) &&
                    !(edge.source === id && removedOutputs.some(p => p.id === edge.sourceHandle))));
            }
        };
        emitter.on('block_update', update);
        emitter.on('graph_edit_start', snapshot);
        return () => { emitter.off('block_update', update); emitter.off('graph_edit_start', snapshot); };
    }, [pushSnapshot, setNodes, setEdges]);

    useEffect(() => {
        const resize = ({id, width, height}: {id:string; width:number; height:number}) => {
            setNodes(current => current.map(node => node.id === id ? {...node, style:{...node.style,width,height},width,height} : node));
        };
        emitter.on('node_resize_end', resize);
        return () => emitter.off('node_resize_end', resize);
    }, [setNodes]);

    const { breadCrumbs, drillInto, removeBreadCrumb, commitCurrentLevel, resetHierarchy, renameCurrent, setInstanceParameters } = breadCrumbHooks({
        setNodes: setNodes as any, setEdges: setEdges as any, setModuleName, moduleName,
        nodesRef, edgesRef,
    });
    const libraryReadOnly = !!inspectedLibrary(breadCrumbs);
    const libraryReadOnlyRef = useRef(libraryReadOnly);
    libraryReadOnlyRef.current = libraryReadOnly;
    const historyScope = JSON.stringify(breadCrumbs.map(crumb => crumb.subsystemNodeId ?? "root"));
    // Canvas snapshots must never be restored into a different hierarchy level.
    useEffect(() => { clearHistory(); }, [historyScope, clearHistory]);
    useEffect(() => {
        const handler = (id: string) => {
            if (libraryReadOnly) return;
            const current = {nodes: nodesRef.current as TReactFlowNode[], edges: edgesRef.current};
            const next = detachLibraryInstance(current, id);
            if (next === current) return;
            pushSnapshot(current.nodes, current.edges);
            setNodes(next.nodes);
            emitter.emit("toast", {type: "success", message: "Library link broken. Double-click to edit this instance; the library is unchanged."});
        };
        emitter.on("detach_library", handler);
        return () => { emitter.off("detach_library", handler); };
    }, [libraryReadOnly, pushSnapshot, setNodes]);

    // Commit inner canvas edits back into the parent breadcrumb's snapshot on every change.
    // This keeps rootNodes (breadCrumbs[0].savedNodes) fresh so auto-save and saveProject
    // always write the current inner graph, and removeBreadCrumb restores the latest edits.
    useEffect(() => {
        if (breadCrumbs.length <= 1) return;
        commitCurrentLevel(nodes, edges);
    }, [nodes, edges, breadCrumbs.length]); // eslint-disable-line react-hooks/exhaustive-deps

    // Root graph: always the top-level design regardless of drill depth.
    // Used for save, generate, and any operation that must reflect the full project.
    const isDrilledIn = breadCrumbs.length > 1;
    const levelParams = isDrilledIn
        ? breadCrumbs[breadCrumbs.length - 2].savedNodes.find(node => node.id === breadCrumbs[breadCrumbs.length - 1].subsystemNodeId)?.data.params ?? NO_PARAMS
        : designParams;
    levelRef.current = {params: levelParams, set: isDrilledIn ? setInstanceParameters : setDesignParams};
    const changeLevelParams = (params: TParam[], released?: string) => {
        if (libraryReadOnly) return;
        pushSnapshot(nodesRef.current, edgesRef.current);
        levelRef.current.set(params);
        if (released) setNodes(current => releaseParameter(current as TReactFlowNode[], released) as typeof current);
    };
    // Every way to change a graph or a parameter ends here: an edit, a paste, undo, and opening a file.
    useEffect(() => {
        const graph = {nodes: nodes as TReactFlowNode[], edges};
        const bound = bindParameters(graph, levelParams);
        if (bound === graph) return;
        setNodes(bound.nodes as typeof nodes);
        if (bound.edges !== edges) setEdges(bound.edges);
    }, [nodes, edges, levelParams, setNodes, setEdges]);
    const rootNodes = isDrilledIn ? breadCrumbs[0].savedNodes : nodes;
    const rootEdges = isDrilledIn ? breadCrumbs[0].savedEdges : edges;
    const rootModuleName = isDrilledIn ? breadCrumbs[0].moduleName : moduleName;
    const synthesisRoot = React.useMemo(() => getFlowGraphJson(rootModuleName, rootNodes as TReactFlowNode[], rootEdges, designParams), [rootModuleName, rootNodes, rootEdges, designParams]);
    const currentDesignKey = React.useMemo(() => captureDesignKey(synthesisRoot), [synthesisRoot]);
    const alignmentRequest = React.useMemo(() => JSON.stringify({module: JSON.parse(currentDesignKey),
        accepted: acceptedOffsets(rootNodes as TReactFlowNode[])}), [currentDesignKey, rootNodes]);
    const snapshot = React.useMemo(() => {
        const scripts = tests.map(t => ({
            id: t.id, name: t.name, script: t.script,
            status: t.status !== "running" && t.status !== "stopped" ? t.status : "idle",
            clocks: t.clocks ?? null, errorMsg: t.errorMsg ?? null,
        }));
        // Persist result summaries in saved projects. Running a bundled example
        // alone must not trigger a discard prompt.
        const testRevision = projectPath ? scripts : scripts.map(t => [t.id, t.name, t.script]);
        return {
            revision: JSON.stringify([currentDesignKey, layoutKey(rootNodes as TReactFlowNode[], rootEdges), acceptedOffsets(rootNodes as TReactFlowNode[]),
                testRevision, vectorInputs, vectorSets, signalUnits, selectedProbeIds]),
            serialize: () => JSON.stringify(createFlowProject(rootModuleName, rootNodes as TReactFlowNode[], rootEdges, {
                params: designParams,
                tests: scripts, vectorInputs, vectorSets, signalUnits, selectedProbeIds,
            }), null, 2),
        };
    }, [currentDesignKey, rootModuleName, rootNodes, rootEdges, designParams, projectPath, tests, vectorInputs, vectorSets, signalUnits, selectedProbeIds]);
    const {flush, markSaved, prepareLeave, prepareReload, change, keepMine} = useProjectPersistence({
        path: projectPath, fileDigest: project.fileDigest, snapshot, tabs: centerTabs, savingCopy: saving,
    });
    const loadProjectFile = async (fp: string, view: "graph" | "json" = "graph", content?: string): Promise<boolean> => {
        const same = projectPath && fp.replaceAll("\\", "/") === projectPath.replaceAll("\\", "/");
        if (view === "json") {
            const text = same ? snapshot.serialize() : await window.electronAPI!.readFile(fp);
            const name = fp.split(/[\\/]/).at(-1)!;
            openCenterTab({id: "file:" + fp, kind: "hdl", label: name + " · JSON",
                file: {fileName: name, fileContent: text}, filePath: fp, readOnly: true});
            return true;
        }
        if (same) {
            resetHierarchy(rootModuleName);
            setNodes(rootNodes);
            setEdges(rootEdges);
            setModuleName(rootModuleName);
            setActiveCenterTab("diagram");
            return true;
        }
        return navigate(async () => prepareProject(fp, content ?? await window.electronAPI!.readFile(fp)), prepareLeave);
    };
    const openProject = async () => {
        try {
            await chooseProject((path, content) => loadProjectFile(path, "graph", content));
        } catch (error) {
            emitter.emit("toast", {type: "error", message: "Could not open project. " + String(error)});
        }
    };
    const clearGraph = () => {
        if (libraryReadOnly) return;
        pushSnapshot(nodes, edges);
        setNodes([]);
        setEdges([]);
    };
    const captureMatches = captureInspection?.capture.designKey === currentDesignKey;
    const capturedSignals = React.useMemo(() => captureInspection && captureMatches ? captureSnapshot(captureInspection.capture, captureInspection.index) : null, [captureInspection, captureMatches]);

    useGraphPreflight(currentDesignKey, rootNodes.length > 0);

    // Keep latest graph state for emitter handler
    const graphStateRef = useRef({ nodes, edges, moduleName });
    graphStateRef.current = { nodes, edges, moduleName };

    useEffect(() => {
        const handler = (moduleData: { graph: { nodes: any[]; edges: any[] }; name: string; _nodeId?: string }) => {
            const { nodes: cur, edges: curE, moduleName: curName } = graphStateRef.current;
            drillInto({
                currentNodes: cur, currentEdges: curE, currentModuleName: curName,
                targetNodes: moduleData.graph.nodes, targetEdges: moduleData.graph.edges, targetName: moduleData.name,
                subsystemNodeId: moduleData._nodeId ?? "",
                batchResult: batchResultRef.current,
            });
        };
        emitter.on("drill_into", handler);
        return () => { emitter.off("drill_into", handler); };
    }, [drillInto]);

    const {
        generatedFiles, isGenerating, generationError,
        generateHDL: exportHDL, restoreGeneratedFiles,
    } = fileManagerHooks(currentDesignKey, rootModuleName, projectPath);
    useEffect(() => {
        if (project.path) void restoreGeneratedFiles(project.path);
        else if (project.source) emitter.emit("toast", {type: "info", message: "Imported graph snapshot. Save as a .flow project to keep edits. The source JSON will not be overwritten."});
    }, [project, restoreGeneratedFiles]);

    const saveProject = useCallback(async () => {
        if (projectPath) return flush(true);
        if (saving.current) return false;
        if (tests.some(t => t.status === 'running') || isGenerating) {
            emitter.emit('toast', {type: 'info', message: 'Wait for the current run or export to finish before saving a copy.'});
            return false;
        }
        saving.current = true;
        try {
            const json = snapshot.serialize();
            const api = window.electronAPI;
            if (!api) {
                const url = URL.createObjectURL(new Blob([json], {type: 'application/json'}));
                const link = document.createElement('a');
                link.href = url; link.download = rootModuleName + '.flow'; link.click();
                URL.revokeObjectURL(url);
                markSaved(snapshot);
                return true;
            }
            const fileName = /^[a-zA-Z_][a-zA-Z0-9_]{0,79}$/.test(rootModuleName) ? rootModuleName : sanitizeIdentifier(rootModuleName).slice(0,80);
            const fp = example ? await api.createExampleProject(fileName, json) : await api.saveFileDialog(rootModuleName + '.flow');
            if (!fp) return false;
            if (!example) await api.writeFile(fp, json);
            markSaved(snapshot, await digest(json));
            setProjectPath(fp);
            for (const test of tests) {
                if (!test.runFiles || test.savedRunPath) continue;
                const storage = await storeTestRun(fp, test, test.runFiles);
                setTests(items => items.map(t => t.id === test.id && t.runFiles === test.runFiles ? {...t, ...storage} : t));
            }
            await rememberProject(fp);
            return true;
        } catch (error) {
            emitter.emit('toast', {type: 'error', message: 'Could not save project. ' + String(error)});
            return false;
        } finally { saving.current = false; }
    }, [projectPath, flush, snapshot, markSaved, rootModuleName, tests, isGenerating, example]);
    const exportContext = useRef({projectPath, currentDesignKey});
    exportContext.current = {projectPath, currentDesignKey};
    const generateHDL = useCallback(async () => {
        if (isGenerating) return;
        const file = await exportHDL();
        const current = exportContext.current;
        if (!file || current.projectPath !== projectPath || current.currentDesignKey !== currentDesignKey) return;
        openCenterTab({id: "hdl_" + file.fileName, kind: "hdl", label: file.fileName, file, readOnly: true});
    }, [exportHDL, isGenerating, projectPath, currentDesignKey, openCenterTab]);

    // Sim always runs against the root (flat) graph — drill-in is just a signal filter view.
    const {
        simActive, beforeEdge, edgeView, simClock, simSignals, simInterpreted,
        simInputs, inputSignals,
        isSimulating, tick, resetSim, setInput,
        runBatch, runTest,
        batchResult, isBatchRunning,
        probeManifest,
    } = simulationHooks(
        rootNodes as TReactFlowNode[], rootEdges, rootModuleName, designParams,
        selectedProbeIds, setSelectedProbeIds,
    );

    // Live clock state belongs to one compiled design. Camera changes, block
    // selection and testbench edits leave currentDesignKey unchanged.
    useEffect(() => { resetSim(); }, [currentDesignKey,resetSim]);
    const batchResultRef = useRef(batchResult);
    useEffect(() => { batchResultRef.current = batchResult; }, [batchResult]);

    const [traceRevision, setTraceRevision] = useState<{key: string; hash: string}>();
    useEffect(() => {
        let active = true;
        if (generatedFiles.some(file => file.trace)) {
            void designDigest(currentDesignKey).then(hash => {
                if (active) setTraceRevision({key: currentDesignKey, hash});
            });
        }
        return () => { active = false; };
    }, [currentDesignKey, generatedFiles]);
    const hdlState = hdlStatus(generatedFiles,traceRevision?.key===currentDesignKey ? traceRevision.hash : undefined,isGenerating,generationError);
    const traceFiles = hdlState==="HDL up to date" && traceRevision?.key === currentDesignKey
        ? generatedFiles.filter(file => file.trace && file.designHash === traceRevision.hash) : [];

    // Rebuild the same breadcrumb stack as manual navigation, starting at the committed root.
    const showOrigin = (path: string[], enterModule=false) => {
        let graph = {nodes: rootNodes as TReactFlowNode[], edges: rootEdges};
        let name = rootModuleName;
        const steps: Parameters<typeof drillInto>[0][] = [];
        for (const id of enterModule ? path : path.slice(0, -1)) {
            const child = graph.nodes.find(n => n.id === id);
            if (!child?.data.graph) return;
            steps.push({currentNodes: graph.nodes, currentEdges: graph.edges, currentModuleName: name,
                targetNodes: child.data.graph.nodes, targetEdges: child.data.graph.edges,
                targetName: child.data.name, subsystemNodeId: id, batchResult});
            graph = child.data.graph;
            name = child.data.name;
        }
        if (!enterModule && !graph.nodes.some(n => n.id === path.at(-1))) return;
        resetHierarchy(rootModuleName);
        steps.forEach(drillInto);
        setModuleName(name);
        setNodes(graph.nodes.map(node => ({...node, selected: !enterModule && node.id === path.at(-1)})));
        setEdges(graph.edges.map(edge => edge.selected ? {...edge, selected: false} : edge));
        setActiveCenterTab("diagram");
    };

    const [generatorDialog, setGeneratorDialog] = useState<{nodeId: string; graph: TModuleGraph; token: string} | null>(null);
    const generatorContext = useRef({token: "", busy: false});
    const generatorToken = React.useMemo(() => JSON.stringify([historyScope, currentDesignKey]), [historyScope, currentDesignKey]);
    generatorContext.current = {
        token: generatorToken,
        busy: isSimulating || isBatchRunning,
    };
    useEffect(() => {
        const open = (nodeId: string) => {
            if (libraryReadOnlyRef.current || generatorContext.current.busy) return;
            const graph = {nodes: nodesRef.current as TReactFlowNode[], edges: edgesRef.current};
            const link = graph.nodes.find(node => node.id === nodeId)?.data.libraryLink;
            if (link?.state !== "linked" || !link.generator) return;
            setGeneratorDialog({nodeId, graph, token: generatorContext.current.token});
        };
        emitter.on("configure_generator", open);
        return () => {emitter.off("configure_generator", open);};
    }, []);

    // Runtime namespaces follow stable node IDs, not editable breadcrumb labels.
    const subsystemPrefix = isDrilledIn
        ? hierarchyPrefix(breadCrumbs.slice(1).map(c => c.subsystemNodeId ?? ""))
        : null;

    // Keyboard shortcuts — use refs for nodes/edges so handler is stable
    useEffect(() => {
        const handler = (e: KeyboardEvent) => {
            if (e.metaKey || e.ctrlKey) {
                if (e.key === 's') { e.preventDefault(); saveProject(); }
                if (e.key === 'd' && !e.defaultPrevented) { e.preventDefault(); generateHDL(); }
                if (libraryReadOnlyRef.current || (e.target instanceof HTMLElement && e.target.closest('input, textarea, [contenteditable="true"], .monaco-editor'))) return;
                if (e.key === 'z' && !e.shiftKey) { e.preventDefault(); undo(nodesRef.current, edgesRef.current); }
                if (e.key === 'z' && e.shiftKey)  { e.preventDefault(); redo(nodesRef.current, edgesRef.current); }
                if (e.key === 'y')                 { e.preventDefault(); redo(nodesRef.current, edgesRef.current); }
            }
        };
        window.addEventListener('keydown', handler);
        return () => window.removeEventListener('keydown', handler);
    }, [saveProject, generateHDL, undo, redo, libraryReadOnly]);

    const rtlNets = React.useMemo(() => {
        const nets = new Map<string, Set<string>>();
        if (hdlState!=="HDL up to date" || traceRevision?.key !== currentDesignKey) return nets;
        for (const file of generatedFiles) {
            if (file.designHash !== traceRevision.hash) continue;
            for (const entry of file.trace ?? []) {
                if (!entry.port || !entry.signal) continue;
                const key = JSON.stringify([...entry.path, entry.port]);
                if (!nets.has(key)) nets.set(key, new Set());
                nets.get(key)!.add(entry.signal);
            }
        }
        return nets;
    }, [traceRevision, currentDesignKey, generatedFiles, hdlState]);

    const viewingVectors = graphMode==='vectors' && activeCenterTab==="diagram";
    const {playback, show:showWaveform, sample:recorded} = useVectorWaveform(batchResult, viewingVectors, simClock, beforeEdge || !!edgeView?.showCaptured);
    const probes = captureInspection ? captureInspection.capture.probeManifest : probeManifest
    const wireSignals = captureInspection ? capturedSignals : recorded?.signals ?? simSignals
    const edgesWithLabels = React.useMemo(() => displayWires({
        nodes: nodes as TReactFlowNode[], edges, probes, signals:wireSignals, rtlNets, subsystemPrefix,
        hierarchy:breadCrumbs.slice(1).map(item => item.subsystemNodeId ?? "")
    }), [nodes, edges, probes, wireSignals, rtlNets, subsystemPrefix, breadCrumbs])

    // Keep center tabs in sync when files regenerate (update fileContent in existing HDL tabs)
    useEffect(() => {
        if (generatedFiles.length === 0) return;
        setCenterTabs(prev => prev.map(tab => {
            if (tab.kind !== "hdl") return tab;
            const updated = generatedFiles.find(f => "hdl_" + f.fileName === tab.id);
            return updated ? { ...tab, file: updated } : tab;
        }));
    }, [generatedFiles]);

    const workspace = activeCenterTab === 'results-home' ? 'results' : workspaceForTab(centerTabs.find(tab => tab.id === activeCenterTab));
    const viewingSynthesis = graphMode==='synthesis' && activeCenterTab==='diagram';
    const leftOpen = viewingSynthesis ? synthesisExplorer : explorerOpen;
    const setLeftOpen = viewingSynthesis ? setSynthesisExplorer : setExplorerOpen;
    const navigateWorkspace = (next: Workspace | 'vectors' | 'synthesis') => {
        setGraphMode(next==='vectors'||next==='synthesis'?next:'graph');
        if (next==='synthesis') {
            setActiveCenterTab('diagram');
            setCaptureInspection(null);
            setHdlBeside(false);
            return;
        }
        if (next==='vectors') {
            setActiveCenterTab('diagram');
            setExplorerOpen(true);
            setCaptureInspection(null);
            return;
        }
        if (next==='results') {setActiveCenterTab('results-home');return;}
        if (next === workspace && next!=='graph') return;
        const existing = [...centerTabs].reverse().find(tab => workspaceForTab(tab) === next);
        if (next === 'graph') {setActiveCenterTab('diagram'); return;}
        if (existing) {setActiveCenterTab(existing.id); return;}

        const test = tests[0] ?? {id: crypto.randomUUID(), name: 'testbench', script: experimentStarter(inputSignals),
            status: 'idle' as const, clocks: null, errorMsg: null, metadata: null, plots: null, quiet: false};
        if (!tests.length) setTests([test]);
        openCenterTab({id: test.id, kind: 'test', label: `${test.name}.py`, test});
    };

    React.useLayoutEffect(() => {
        setPanel({project: projectPath, signals: terminalSignals(centerTabs.find(tab=>tab.id===activeCenterTab),
            captureInspection, batchResult, tests, currentDesignKey, playback?.index ?? undefined)});
    }, [setPanel, projectPath, centerTabs, activeCenterTab, captureInspection, batchResult, tests, currentDesignKey, playback?.index]);
    React.useLayoutEffect(() => () => setPanel(null), [setPanel]);

    const busy = isGenerating || isBatchRunning || isSimulating || tests.some(t => t.status === "running");
    const reloadGraph = async () => {
        if (!projectPath || busy) return;
        try {
            await navigate(async () => {
                const next = await prepareProject(projectPath, await window.electronAPI!.readFile(projectPath));
                if (!next.path) throw Error("Expected a .flow project.");
                return {...next, view: {explorer: explorerOpen, library: rightOpen,
                    viewport: isDrilledIn ? undefined : viewport.current}};
            }, prepareReload);
        } catch (error) {
            emitter.emit("toast", {type: "error", message: "Could not reload graph. " + String(error)});
        }
    };

    return (
        <EdgeDisplayProvider>
                <Navbar
                    generationError={generationError}
                    projectPath={projectPath}
                    onOpenSettings={() => setShowSettings(true)}
                    exampleName={example}
                    saveCopy={saveProject}
                    onGoHome={() => void navigate(async () => null, prepareLeave)}
                />
                <nav aria-label="Workspace" className="workspace-navigation">
                    <button aria-label="Toggle sidebar" aria-pressed={leftOpen} onClick={() => setLeftOpen(value => !value)}><PanelLeft size={16} /></button>
                    {([{id: 'graph', label: 'Flowgraph', icon: Workflow}, {id:'vectors', label:'Vectors', icon:ListOrdered}, {id: 'testbench', label: 'Testbench', icon: FlaskConical},
                        {id: 'results', label: 'Results', icon: BarChart2}, {id:'synthesis', label:'Synthesis', icon:Cpu}] as const).map(({id, label, icon: Icon}) =>
                        <button key={id} aria-current={(viewingSynthesis ? 'synthesis' : viewingVectors ? 'vectors' : workspace) === id ? 'page' : undefined} onClick={() => navigateWorkspace(id)}><Icon size={16} />{label}</button>)}
                    {(viewingVectors || workspace !== 'graph') && <span className="workspace-hint">
                        {viewingVectors ? "Step the current graph · No HDL export needed"
                            : workspace === 'testbench' ? 'Ctrl/Cmd + Enter to run · No HDL export needed'
                            : 'Select a test to inspect its latest result'}
                    </span>}
                </nav>
                {captureInspection && workspace === "graph" && <div role="status" className="flex flex-wrap items-center gap-3 border-b border-border bg-[var(--surface)] px-3 py-2 text-xs text-[var(--text)]">
                    <span className="flex min-w-0 gap-1" title={captureInspection.source}>
                        <strong className="max-w-64 truncate">{captureInspection.source ?? "Recorded capture"}</strong>
                        <span className="shrink-0">· {captureInspection.capture.id.replace(/^run-(\d+)$/, "Capture $1")}</span>
                    </span>
                    {captureMatches ? <>
                        <button disabled={captureInspection.index===0} onClick={()=>setCaptureInspection({...captureInspection,index:captureInspection.index-1})}>Previous</button>
                        <CaptureTimeline capture={captureInspection.capture} index={captureInspection.index}
                            move={index=>setCaptureInspection({...captureInspection,index})}/>
                        <button disabled={captureInspection.index===captureInspection.capture.clocks-1} onClick={()=>setCaptureInspection({...captureInspection,index:captureInspection.index+1})}>Next</button>
                        <span className="text-[var(--muted)]">Recorded · Live paused at clock {simClock}</span>
                    </> : <span>Graph changed. Recorded values hidden.</span>}
                    <button className="rounded border border-border px-2 py-1" onClick={()=>setCaptureInspection(null)}>Return to live session</button>
                </div>}

                <div className="flex flex-1 min-h-0">
                    {/* Left: file explorer + sim */}
                    <LeftPanel
                        vectorsOpen={viewingVectors}
                        vectorSets={vectorSets} setVectorSets={setVectorSets}
                        signalUnits={signalUnits}
                        setSignalUnits={setSignalUnits}
                        workspace={workspace}
                        onRemoveTest={id => {
                            setTests(current => current.filter(test => test.id !== id));
                            setCenterTabs(current => current.filter(tab => tab.id !== id));
                            setActiveCenterTab(current => current === id ? 'diagram' : current);
                        }}
                        activeTab={activeCenterTab}
                        protectedPaths={[...(projectPath ? [projectPath] : []), ...centerTabs.flatMap(tab => tab.kind === 'hdl' && tab.filePath ? [tab.filePath] : [])]}
                        open={leftOpen}
                        setOpen={setLeftOpen}
                        projectPath={projectPath}
                        generatedFiles={generatedFiles}
                        saveProject={saveProject}
                        openProject={openProject}
                        onOpenGraph={loadProjectFile}
                        clearGraph={clearGraph}
                        tests={tests}
                        setTests={setTests}
                        runTest={runTest}
                        showResult={id=>{selectResult(id);navigateWorkspace('results');}}
                        onOpenTab={openCenterTab}
                        edgeView={edgeView}
                        beforeEdge={beforeEdge}
                        simClock={simClock}
                        playback={playback}
                        toggleWaveform={() => {
                            if (playback) {playback.close();return;}
                            if (!batchResult) return;
                            navigateWorkspace('vectors');
                            edgeView?.setShowCaptured(false);
                            showWaveform(batchResult);
                        }}
                        simSignals={recorded?.signals ?? simSignals}
                        simInterpreted={recorded ? recorded.interpreted : simInterpreted}
                        simInputs={simInputs}
                        inputSignals={inputSignals}
                        isSimulating={isSimulating}
                        tick={(clocks, controls) => {setCaptureInspection(null); return tick(clocks, controls);}}
                        resetSim={() => {setCaptureInspection(null); resetSim();}}
                        setInput={setInput}
                        runBatch={async (inputs, options) => {
                            setCaptureInspection(null);
                            edgeView?.setShowCaptured(false);
                            const result = await runBatch(inputs, options);
                            if (result) showWaveform(result);
                            return result;
                        }}
                        batchResult={batchResult}
                        isBatchRunning={isBatchRunning}
                        vectorInputs={vectorInputs}
                        setVectorInputs={setVectorInputs}
                        probeManifest={probeManifest}
                        selectedProbeIds={selectedProbeIds}
                        setSelectedProbeIds={setSelectedProbeIds}
                        subsystemPrefix={subsystemPrefix}
                        drillLevel={breadCrumbs.length}
                    />

                    {/* Center: tabbed pane (diagram + editors) */}
                    <ReactFlowProvider>
                        <CenterPane viewport={viewport} authorizeTests={authorizeTests} playback={playback} subsystemPrefix={subsystemPrefix}
                            hdlState={hdlState} hdlBeside={hdlBeside} setHdlBeside={setHdlBeside} refreshHdl={exportHDL}
                            synthesisOpen={viewingSynthesis} closeSynthesis={()=>setGraphMode('graph')}
                            synthesisRoot={synthesisRoot} traceFiles={traceFiles} traceRoot={rootNodes as TReactFlowNode[]} showOrigin={showOrigin}
                            workspace={workspace}
                            projectPath={projectPath}
                            captureInspection={captureInspection}
                            selectedResult={selectedResult} selectResult={selectResult}
                            clearInspection={()=>setCaptureInspection(null)}
                            currentDesignKey={currentDesignKey}
                            showCaptureGraph={()=>navigateWorkspace('graph')}
                            inspectCapture={setCaptureInspection}
                            searchEntries={[...blockDescriptors.map(entry => ({...entry, category: "Block" as const})), ...moduleDescriptors.map(entry => ({...entry, category: "Module" as const}))]}
                            beforeInsert={() => pushSnapshot(nodesRef.current, edgesRef.current)}
                            tabs={centerTabs}
                            setTabs={setCenterTabs}
                            activeTab={activeCenterTab}
                            setActiveTab={setActiveCenterTab}
                            closeTab={closeCenterTab}
                            openTab={openCenterTab}
                            tests={tests}
                            setTests={setTests}
                            runTest={runTest}
                            nodes={nodes as any}
                            edges={edgesWithLabels}
                            setNodes={setNodes as any}
                            setEdges={setEdges}
                            onNodesChange={onNodesChangeWithHistory as any}
                            onEdgesChange={onEdgesChangeWithHistory as any}
                            onConnect={onConnectWithHistory}
                            onDrop={onDropWithHistory}
                            onDragOver={onDragOver}
                            onNodeDragStart={onNodeDragStart}
                            generateHDL={generateHDL}
                            moduleName={moduleName}
                            levelParams={levelParams} changeLevelParams={changeLevelParams}
                            setModuleName={renameCurrent}
                            isGenerating={isGenerating}
                            hierarchyPath={breadCrumbs.slice(1).flatMap(crumb => crumb.subsystemNodeId ? [crumb.subsystemNodeId] : [])}
                            alignmentRequest={alignmentRequest}
                            breadCrumbs={breadCrumbs}
                            removeBreadCrumb={removeBreadCrumb}
                        />
                    </ReactFlowProvider>

                    {/* Right: block + module library */}
                    {workspace === "graph" && !viewingVectors && !viewingSynthesis && !(hdlBeside && activeCenterTab==="diagram") && <RightPanel
                        open={rightOpen}
                        setOpen={setRightOpen}
                        blockDescriptors={blockDescriptors}
                        moduleDescriptors={moduleDescriptors}
                        importModuleFromFile={importModuleFromFile}
                        custom={library.custom}
                        openSource={async source => {
                            try {
                                const path = await window.electronAPI?.openFileDialog({defaultPath:source});
                                if (path) await loadProjectFile(path);
                            } catch (error) {
                                emitter.emit("toast", {type:"error", message:"Could not open project. " + String(error)});
                            }
                        }}
                    />}
                </div>

                {projectPath && change && <ProjectChangeNotice path={projectPath} missing={change.digest === null}
                    busy={busy} reload={reloadGraph} keepMine={keepMine}/>}

                <Toast />

                {generatorDialog && <GeneratorDialog nodeId={generatorDialog.nodeId} graph={generatorDialog.graph}
                    onClose={() => setGeneratorDialog(null)} onApply={async replacement => {
                        const assertCurrent = () => {
                            if (generatorContext.current.token !== generatorDialog.token || libraryReadOnlyRef.current)
                                throw new Error("Design changed. Close this dialog and preview again.");
                            if (generatorContext.current.busy) throw new Error("Wait for simulation to finish before applying.");
                        };
                        assertCurrent();
                        const next = await validateLibraryReplacement(replacement, async graph => {
                            // Only a generator that validates its own expansion can be configured before wiring.
                            if (replacement.allowUnwired &&
                                !graph.edges.some(e=>e.source===replacement.nodeId || e.target===replacement.nodeId)) return;
                            const committed = commitHierarchy(breadCrumbs, graph);
                            const root = breadCrumbs.length > 1 ? {nodes: committed[0].savedNodes, edges: committed[0].savedEdges} : graph;
                            const response = await fetch(`${API_BASE}/api/validate/`, {
                                method: "POST", headers: {"Content-Type": "application/json"},
                                body: JSON.stringify({module: hardwareModule(getFlowGraphJson(rootModuleName, root.nodes, root.edges, designParams))}),
                            });
                            const result = await response.json();
                            if (!response.ok || !result.success) throw new Error(formatApiError(result, response.status));
                        }, () => ({nodes: nodesRef.current as TReactFlowNode[], edges: edgesRef.current}));
                        assertCurrent();
                        pushSnapshot(nodesRef.current, edgesRef.current);
                        nodesRef.current = next.nodes; edgesRef.current = next.edges;
                        setNodes(next.nodes); setEdges(next.edges);
                        resetSim();
                        setSelectedProbeIds([]);
                        setActiveCenterTab("diagram");
                        emitter.emit("toast", {type: "success", message: "Generated subsystem updated. Simulation cleared; undo is available."});
                    }} />}

                {showSettings && <SettingsModal onClose={() => setShowSettings(false)} />}
        </EdgeDisplayProvider>
    );
};

export default App;
