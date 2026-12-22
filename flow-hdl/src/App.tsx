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
import { simulationHooks, signalName, sanitizeIdentifier } from "./hooks/simulation/SimulationHooks.ts";
import { emitter } from "./events/Emitter.ts";
import { EdgeDisplayProvider } from "./context/EdgeDisplayContext.tsx";
import {workspaceForTab, type Workspace} from './lib/Workspace.ts';
import {experimentStarter} from './lib/ExperimentScript.ts';
import {Workflow, FlaskConical, BarChart2, PanelLeft, Cpu, ListOrdered} from 'lucide-react';
import Navbar from "./components/layout/Navbar.tsx";
import LeftPanel from "./components/layout/LeftPanel.tsx";
import CenterPane from "./components/layout/CenterPane.tsx";
import RightPanel from "./components/layout/RightPanel.tsx";
import {terminalSignals} from "./lib/TerminalSignals.ts";
import BackendLogPanel from "./components/layout/BackendLogPanel.tsx";
import SettingsModal from "./components/layout/SettingsModal.tsx";
import { TCenterTab } from "./types/TCenterTab.ts";
import { TTest } from "./types/TTest.ts";
import {getBlockContract} from "./lib/BlockContracts.ts";
import {blockLatencyLabel} from "./lib/BlockPresentation.ts";
import {formatPortType} from "./lib/PortType.ts";
import {digest} from "./lib/RtlTrace.ts";
import { getFlowGraphJson } from "./lib/ModuleGeneration.ts";
import WelcomeScreen from "./components/layout/WelcomeScreen.tsx";
import {restoreProjectTests} from "./lib/ProjectTests.ts";
import { useUndoRedo } from "./hooks/flowgraph/UndoRedoHooks.ts";
import { createFlowProject } from "./lib/FlowFormat.ts";
import {projectFileIdentity} from "./lib/ProjectFileIdentity.ts";
import {useGraphPreflight} from "./hooks/flowgraph/GraphPreflightHooks.ts";
import {inspectSignal, subsystemOutputSignal} from "./lib/SignalInspection.ts";
import GeneratorDialog from "./components/flowgraph/GeneratorDialog.tsx";
import {captureDesignKey, captureSnapshot, type CaptureInspection} from "./lib/ScriptCapture.ts";
import {validateLibraryReplacement} from "./lib/LibraryRegeneration.ts";
import {commitHierarchy} from "./lib/HierarchyEditing.ts";
import type {TModuleGraph} from "./types/TModuleConfig.ts";
import {API_BASE} from "./lib/ApiBase.ts";
import {formatApiError} from "./lib/ApiDiagnostics.ts";



function exampleKey(design:string, nodes:TModuleGraph['nodes'], edges:TModuleGraph['edges'], tests:TTest[], vectors:Record<string,string>, probes:string[]) {
    const layout = (items:TModuleGraph['nodes'], wires:TModuleGraph['edges']):unknown[] => [
        items.map(n => [n.position,n.style,n.data.graph && layout(n.data.graph.nodes,n.data.graph.edges)]),
        wires.map(w => [w.data?.centerX,w.data?.centerY]),
    ];
    return JSON.stringify([design,layout(nodes,edges),tests.map(t=>[t.id,t.name,t.script]),vectors,probes]);
}

const App = () => {
    const [appState, setAppState] = useState<'welcome' | 'editing'>('welcome');
    const [explorerOpen, setExplorerOpen] = useState(true);
    const [synthesisExplorer, setSynthesisExplorer] = useState(false);
    const [hdlBeside, setHdlBeside] = useState(false);
    const [rightOpen, setRightOpen] = useState(true);
    const pendingTrust = useRef<{file:string} | null>(null)
    const authorizeTests = useCallback(async () => {
        const pending = pendingTrust.current
        if (!pending) return true
        const accepted = await window.electronAPI?.confirm(
            'Run Python testbenches from ' + pending.file + '? They run with your account’s permissions. Only continue if you trust this project.')
        if (!accepted || pending !== pendingTrust.current) return false
        pendingTrust.current = null
        return true
    }, [])
    const [projectPath, setProjectPath] = useState<string | null>(null);
    const [example, setExample] = useState<{name:string; baseline:string} | null>(null);
    const saving = useRef(false);
    const discardExample = useRef<() => boolean>(() => true);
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
    const [tests, setTests] = useState<TTest[]>([]);
    const [captureInspection, setCaptureInspection] = useState<CaptureInspection | null>(null);
    // Sim vector inputs (lifted so they persist across tab switches and are saved to project)
    const [graphMode,setGraphMode] = useState<'graph'|'vectors'|'synthesis'>('graph');
    const [vectorSets,setVectorSets]=useState<VectorSet[]>([]);
    const [signalUnits,setSignalUnits] = useState(false);
    const [vectorInputs, setVectorInputs] = useState<Record<string, string>>({});
    const [selectedProbeIds, setSelectedProbeIds] = useState<string[]>([]);
    const restoreGeneratedFilesRef = useRef<((path: string) => Promise<void>) | null>(null);
    const resetHierarchyRef = useRef<(name: string) => void>(() => {});

    const {
        nodes, edges, setNodes, setEdges,
        onNodesChange, onEdgesChange, onConnect,
        onDrop, onDragOver,
        moduleName, setModuleName,
        exportModule, importGraph, loadGraphFromJson, clearGraph,
    } = graphHooks();

    const { pushSnapshot, undo, redo, canUndo, canRedo, clearHistory } = useUndoRedo(
        setNodes as any,
        setEdges,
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

    // Push snapshot on block param changes (stable — only re-registers when pushSnapshot changes)
    useEffect(() => {
        const handler = () => pushSnapshot(nodesRef.current, edgesRef.current);
        emitter.on('block_update', handler);
        emitter.on('graph_edit_start', handler);
        return () => { emitter.off('block_update', handler); emitter.off('graph_edit_start', handler); };
    }, [pushSnapshot]);

    useEffect(() => {
        const resize = ({id, width, height}: {id:string; width:number; height:number}) => {
            setNodes(current => current.map(node => node.id === id ? {...node, style:{...node.style,width,height},width,height} : node));
        };
        emitter.on('node_resize_end', resize);
        return () => emitter.off('node_resize_end', resize);
    }, [setNodes]);

    // Dynamic ports must not leave invisible dangling wires when disabled.
    useEffect(() => {
        const handler = ({id, inputPortIds, outputPortIds}: {
            id: string; inputPortIds: string[]; outputPortIds: string[];
        }) => {
            const removedInputs = new Set(inputPortIds);
            const removedOutputs = new Set(outputPortIds);
            setEdges(current => current.filter(edge => !(
                (edge.target === id && edge.targetHandle && removedInputs.has(edge.targetHandle)) ||
                (edge.source === id && edge.sourceHandle && removedOutputs.has(edge.sourceHandle))
            )));
        };
        emitter.on('block_ports_removed', handler);
        return () => { emitter.off('block_ports_removed', handler); };
    }, [setEdges]);

    const pushRecentProject = useCallback(async (fp: string) => {
        if (!window.electronAPI) return;
        const prefs = await window.electronAPI.getPreferences();
        const existing: string[] = prefs.recentProjects ?? [];
        const updated = [fp, ...existing.filter(p => p !== fp)].slice(0, 8);
        await window.electronAPI.setPreferences({ recentProjects: updated });
    }, []);

    const loadTestsFromConfig = useCallback((tests: Array<{id?: string; name: string; script: string}>) => {
        setTests(restoreProjectTests(tests));
    }, []);

    const startNew = useCallback(async (name: string, folderPath: string) => {
        const projectDir = `${folderPath}/${name}`
        const flowFile = `${projectDir}/${name}.flow`
        if (window.electronAPI) {
            await window.electronAPI.ensureDirectory(projectDir)
            await window.electronAPI.ensureDirectory(`${projectDir}/hdl`)
            const initialData = createFlowProject(name, [], []);
            await window.electronAPI.writeFile(flowFile, JSON.stringify(initialData, null, 2))
            await pushRecentProject(flowFile)
        }
        pendingTrust.current = null
        setExample(null);
        clearGraph();
        setProjectPath(window.electronAPI ? flowFile : null);
        setModuleName(name);
        setTests([]);
        setSelectedProbeIds([]);
        setAppState('editing');
    }, [clearGraph, setModuleName, pushRecentProject]);

    const openExample = useCallback(async (entry: typeof catalog[number]) => {
        const config = await loadModuleConfig(entry);
        const name = config.name ?? 'top_module';
        const exampleTests = restoreProjectTests(config.tests ?? []);
        const document = createFlowProject(name, config.graph.nodes as TReactFlowNode[], config.graph.edges, {
            tests: exampleTests.map(({id, name, script}) => ({id, name, script})),
        });
        const graph = document.graph;
        pendingTrust.current = null
        setExample({name,baseline:exampleKey(captureDesignKey(getFlowGraphJson(name,graph.nodes,graph.edges)),
            graph.nodes,graph.edges,exampleTests,{},[])});
        resetHierarchyRef.current(name);
        setNodes(document.graph.nodes as TReactFlowNode[]);
        setEdges(document.graph.edges);
        setModuleName(name);
        setTests(exampleTests);
        setProjectPath(null);
        setVectorInputs({});
        setSignalUnits(false);
        setVectorSets([]);
        setSelectedProbeIds([]);
        setCaptureInspection(null);
        setCenterTabs([{id: 'diagram', kind: 'diagram', label: 'Flowgraph'}]);
        setActiveCenterTab('diagram');
        setAppState('editing');
    }, [setNodes, setEdges, setModuleName]);

    // Ref always pointing to the root (top-level) graph — updated after breadCrumbs is available
    const rootGraphRef = useRef({ nodes, edges, moduleName });

    // Auto-save: write to project file 1.5s after any graph change
    useEffect(() => {
        if (!projectPath || !window.electronAPI) return
        const timer = setTimeout(async () => {
            const { nodes: rn, edges: re, moduleName: rm } = rootGraphRef.current;
            const data = createFlowProject(rm, rn as TReactFlowNode[], re, {
                tests: tests.map(t => ({
                    id: t.id,
                    name: t.name,
                    script: t.script,
                    status: t.status !== "running" ? t.status : "idle",
                    clocks: t.clocks ?? null,
                    errorMsg: t.errorMsg ?? null,
                })),
                vectorInputs, vectorSets, signalUnits,
                selectedProbeIds,
            });
            try {
                await window.electronAPI!.writeFile(projectPath, JSON.stringify(data, null, 2))
            } catch (err) {
                console.error('Auto-save failed:', err)
            }
        }, 1500)
        return () => clearTimeout(timer)
    }, [nodes, edges, moduleName, projectPath, tests, vectorInputs, vectorSets, signalUnits, selectedProbeIds])

    const loadProjectFile = useCallback(async (fp: string, view: 'graph' | 'json' = 'graph'): Promise<boolean> => {
        if (view === 'json') {
            const root = rootGraphRef.current;
            const content = fp === projectPath ? JSON.stringify(createFlowProject(root.moduleName,
                root.nodes as TReactFlowNode[], root.edges, {tests:tests.map(({id,name,script})=>({id,name,script})), vectorInputs,vectorSets,signalUnits,selectedProbeIds}),null,2)
                : await window.electronAPI!.readFile(fp);
            const name = fp.split('/').at(-1)!;
            const tab: TCenterTab = {id:`file:${fp}`,kind:'hdl',label:`${name} · JSON`,file:{fileName:name,fileContent:content},filePath:fp,readOnly:true};
            setCenterTabs(current=>[...current.filter(item=>item.id!==tab.id),tab]);
            setActiveCenterTab(tab.id);
            return true;
        }
        if (fp === projectPath) {
            const root = rootGraphRef.current;
            resetHierarchyRef.current(root.moduleName);
            setNodes(root.nodes);
            setEdges(root.edges);
            setModuleName(root.moduleName);
            setActiveCenterTab('diagram');
            return true;
        }
        if (!discardExample.current()) return false;
        const content = await window.electronAPI!.readFile(fp)
        const identity = projectFileIdentity(fp, content);
        // Flush pending autosave before switching away from its authoritative file.
        if (projectPath) {
            const root = rootGraphRef.current;
            await window.electronAPI!.writeFile(projectPath, JSON.stringify(createFlowProject(root.moduleName,
                root.nodes as TReactFlowNode[], root.edges, {tests:tests.map(({id,name,script})=>({id,name,script})),
                    vectorInputs, vectorSets, signalUnits, selectedProbeIds}), null, 2));
        }
        resetHierarchyRef.current(identity.parsed.document.name);
        const result = await loadGraphFromJson(content)
        if (!result) return false
        setExample(null);
        clearHistory();
        setHdlBeside(false);
        pendingTrust.current = result.tests?.length ? {file:fp} : null
        setProjectPath(identity.projectPath)
        setCenterTabs([{id: 'diagram', kind: 'diagram', label: 'Flowgraph'}]);
        setActiveCenterTab('diagram');
        setCaptureInspection(null);
        if (result.tests?.length) loadTestsFromConfig(result.tests as any); else setTests([])
        if (result.simState?.vectorInputs) setVectorInputs(result.simState.vectorInputs); else setVectorInputs({})
        setVectorSets(readVectorSets(result.simState?.vectorSets));
        setSignalUnits(result.simState?.signalUnits===true);
        setGraphMode('graph');
        setSelectedProbeIds(result.simState?.selectedProbeIds ?? [])
        await pushRecentProject(fp)
        if (identity.projectPath) await restoreGeneratedFilesRef.current?.(fp)
        else emitter.emit('toast', {type: 'info', message: 'Imported graph snapshot. Save as a .flow project to keep edits; the source JSON will not be overwritten.'});
        setAppState('editing')
        return true
    }, [clearHistory, loadGraphFromJson, loadTestsFromConfig, pushRecentProject, projectPath, tests, vectorInputs, vectorSets, signalUnits, selectedProbeIds])

    const openProject = useCallback(async () => {
        if (window.electronAPI) {
            const fp = await window.electronAPI.openFileDialog({ filters: [{ name: 'Flow Project', extensions: ['flow', 'json'] }] })
            if (!fp) return
            await loadProjectFile(fp)
        } else {
            // web fallback: programmatically create file input
            const input = document.createElement('input')
            input.type = 'file'
            input.accept = '.flow,.json'
            input.onchange = (e) => importGraph(e as any)
            input.click()
        }
    }, [loadProjectFile, importGraph])

    const openRecentProject = useCallback(async (fp: string) => {
        if (!await loadProjectFile(fp)) throw Error('Unable to open project');
    }, [loadProjectFile])

    const saveProject = useCallback(async () => {
        const { nodes: rn, edges: re, moduleName: rm } = rootGraphRef.current;
        const data = createFlowProject(rm, rn as TReactFlowNode[], re, {
            tests: tests.map(t => ({
                id: t.id,
                name: t.name,
                script: t.script,
                status: t.status !== "running" ? t.status : "idle",
                clocks: t.clocks ?? null,
                errorMsg: t.errorMsg ?? null,
            })),
            vectorInputs, vectorSets, signalUnits,
            selectedProbeIds,
        });
        const json = JSON.stringify(data, null, 2)
        if (window.electronAPI) {
            if (saving.current) return false;
            if (example && (tests.some(t=>t.status==='running') || generatingRef.current)) {
                emitter.emit('toast',{type:'info',message:'Wait for the current run or export to finish before saving a copy.'});
                return false;
            }
            saving.current = true;
            try {
                const copy = example && !projectPath;
                const fileName = /^[a-zA-Z_][a-zA-Z0-9_]{0,79}$/.test(rm) ? rm : sanitizeIdentifier(rm).slice(0,80);
                const fp = projectPath ?? (copy
                    ? await window.electronAPI.createExampleProject(fileName, json)
                    : await window.electronAPI.saveFileDialog(rm+'.flow'));
                if (!fp) return false;
                if (!copy) await window.electronAPI.writeFile(fp, json);
                setProjectPath(fp);
                setExample(null);
                if (!projectPath) for (const test of tests) {
                    if (!test.runFiles || test.savedRunPath) continue;
                    const storage = await storeTestRun(fp,test,test.runFiles);
                    setTests(items=>items.map(t=>t.id===test.id && t.runFiles===test.runFiles ? {...t,...storage} : t));
                }
                await pushRecentProject(fp);
                return true;
            } catch (error) {
                emitter.emit('toast',{type:'error',message:'Could not save project: '+String(error)});
                return false;
            } finally { saving.current = false; }
        } else {
            // web fallback
            const blob = new Blob([json], { type: 'application/json' })
            const url = URL.createObjectURL(blob)
            const a = document.createElement('a')
            a.href = url; a.download = `${rm}.flow`; a.click()
            URL.revokeObjectURL(url)
        }
    }, [tests, projectPath, vectorInputs, vectorSets, signalUnits, selectedProbeIds, example, pushRecentProject])

    const { blockDescriptors, importBlockFromFile } = blockHooks();
    const { moduleDescriptors, importModuleFromFile } = moduleHooks(appState === 'editing');

    const { breadCrumbs, drillInto, removeBreadCrumb, commitCurrentLevel, resetHierarchy, renameCurrent } = breadCrumbHooks({
        setNodes: setNodes as any, setEdges: setEdges as any, setModuleName, moduleName,
        nodesRef, edgesRef,
    });
    resetHierarchyRef.current = resetHierarchy;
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
    const rootNodes = isDrilledIn ? breadCrumbs[0].savedNodes : nodes;
    const rootEdges = isDrilledIn ? breadCrumbs[0].savedEdges : edges;
    const rootModuleName = isDrilledIn ? breadCrumbs[0].moduleName : moduleName;
    const synthesisRoot = React.useMemo(() => getFlowGraphJson(rootModuleName, rootNodes as TReactFlowNode[], rootEdges), [rootModuleName, rootNodes, rootEdges]);
    const currentDesignKey = React.useMemo(() => captureDesignKey(synthesisRoot), [synthesisRoot]);
    const modifiedExample = !!example && (vectorSets.length>0 || signalUnits || example.baseline !== exampleKey(currentDesignKey,rootNodes as TReactFlowNode[],rootEdges,tests,vectorInputs,selectedProbeIds));
    discardExample.current = () => !saving.current && (!modifiedExample || window.confirm('Discard your changes to this example? Choose Cancel to return and save a copy.'));
    useEffect(() => {
        if (!modifiedExample) return;
        const closing = (event:BeforeUnloadEvent) => {
            event.preventDefault();
            event.returnValue = true;
        };
        window.addEventListener('beforeunload',closing);
        return () => window.removeEventListener('beforeunload',closing);
    }, [modifiedExample]);
    const captureMatches = captureInspection?.capture.designKey === currentDesignKey;
    const capturedSignals = React.useMemo(() => captureInspection && captureMatches ? captureSnapshot(captureInspection.capture, captureInspection.index) : null, [captureInspection, captureMatches]);

    useGraphPreflight(
        rootNodes as TReactFlowNode[], rootEdges, rootModuleName, appState === "editing",
    );

    // Keep rootGraphRef in sync so auto-save (declared before breadCrumbs) always sees root graph
    useEffect(() => {
        rootGraphRef.current = { nodes: rootNodes, edges: rootEdges, moduleName: rootModuleName };
    }, [rootNodes, rootEdges, rootModuleName]);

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
    } = fileManagerHooks(rootNodes as TReactFlowNode[], rootEdges, rootModuleName, projectPath);
    const generatingRef = useRef(isGenerating);
    generatingRef.current = isGenerating;
    restoreGeneratedFilesRef.current = restoreGeneratedFiles;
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
        simHistory, simInputs, inputSignals,
        isSimulating, tick, resetSim, setInput,
        runBatch, runTest,
        batchResult, isBatchRunning,
        probeManifest,
    } = simulationHooks(
        rootNodes as TReactFlowNode[], rootEdges, rootModuleName,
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
            void digest(currentDesignKey).then(hash => {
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
    generatorContext.current = {
        token: JSON.stringify({scope: historyScope, root: getFlowGraphJson(rootModuleName, rootNodes as TReactFlowNode[], rootEdges)}),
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
        if (appState !== "editing") return;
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
    }, [appState, saveProject, generateHDL, undo, redo, libraryReadOnly]);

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

    // Enrich edges with source port type info + sim values
    const edgesWithLabels = edges.map(e => {
        const srcNode = (nodes as any[]).find(n => n.id === e.source);
        const srcPort = srcNode?.data?.outputPorts?.find((p: any) => p.id === e.sourceHandle);
        const contract = srcNode && getBlockContract(srcNode.data.id);
        const delay = blockLatencyLabel(contract, srcNode?.data.params ?? []) ??
            (contract?.timing.latency.kind === "fixed" && contract.timing.latency.value === 0 ? "0 clk" : undefined);
        const names = rtlNets.get(JSON.stringify([...breadCrumbs.slice(1).map(c => c.subsystemNodeId), e.source, e.sourceHandle]));
        const typeData = srcPort ? {
            portWidth: srcPort.widthValue,
            portSigned: srcPort.signed,
            portPara: srcPort.parallelization ?? 1,
            portDataType: srcPort.dataType ?? "int",
            portFractionBits: srcPort.fractionBits ?? 0,
        } : {};

        // Mirror inport_signal_name: wireName > node name > nodeId_portId
        const namedEdge = edges.find(x => x.source === e.source && x.sourceHandle === e.sourceHandle && (x.data as any)?.wireName);
        const wireName = (namedEdge?.data as any)?.wireName;
        const inPortName = srcNode?.data?.id === "inPort" ? sanitizeIdentifier(srcNode?.data?.name ?? "") : null;
        const localSig = wireName ? sanitizeIdentifier(wireName) : (inPortName || signalName(e.source, e.sourceHandle ?? ""));
        // When drilled into a subsystem, signal names in the flat sim are prefixed
        const observedBase = srcNode ? subsystemOutputSignal(srcNode, e.sourceHandle ?? "") ?? localSig : localSig;
        const sig = subsystemPrefix ? subsystemPrefix + observedBase : observedBase;
        const inspection = srcPort ? inspectSignal(sig, srcPort, captureInspection ? capturedSignals : simSignals) : undefined;
        return {
            ...e,
            data: {
                ...(e.data ?? {}),
                ...typeData,
                portQValue: undefined,
                signalValue: inspection?.interpreted,
                signalDetail: inspection?.detail,
                signalNonzero: inspection?.nonzero,
                wireHint: [srcPort && formatPortType(srcPort), delay && "Source latency " + delay,
                    names && "RTL " + [...names].join(", "), inspection?.interpreted && "Value " + inspection.interpreted,
                    inspection?.raw && "Raw " + inspection.raw].filter(Boolean).join("\n"),
            },
            label: inspection?.raw,
        };
    });

    // Keep center tabs in sync when files regenerate (update fileContent in existing HDL tabs)
    useEffect(() => {
        if (generatedFiles.length === 0) return;
        setCenterTabs(prev => prev.map(tab => {
            if (tab.kind !== "hdl") return tab;
            const updated = generatedFiles.find(f => "hdl_" + f.fileName === tab.id);
            return updated ? { ...tab, file: updated } : tab;
        }));
    }, [generatedFiles]);

    // Keep the open waveform tab live — tick() and runBatch() both update batchResult,
    // so this effect ensures the waveform viewer always reflects the latest data.
    useEffect(() => {
        if (!batchResult) {
            setCenterTabs(prev=>prev.some(tab=>tab.kind==="waveform") ? prev.filter(tab=>tab.kind!=="waveform") : prev);
            setActiveCenterTab(current=>current==="waveform" ? "diagram" : current);
            return;
        }
        setCenterTabs(prev => prev.map(tab =>
            tab.id === "waveform" && tab.kind === "waveform"
                ? { ...tab, batchResult }
                : tab
        ));
    }, [batchResult]);

    if (appState === 'welcome') {
        const modules = catalog.filter(m => isStandardModule(m.id))
        const examples = import.meta.env.DEV && import.meta.env.VITE_FLOW_ALL_EXAMPLES==='1'
            ? catalog : catalog.filter(m=>starterExamples.includes(m.name));
        return (
            <WelcomeScreen
                onNew={startNew}
                onOpen={openProject}
                examples={examples}
                modules={modules}
                onExample={(index, standalone) => openExample((standalone ? modules : examples)[index])}
                onOpenRecent={openRecentProject}
            />
        );
    }

    const workspace = activeCenterTab === 'results-home' ? 'results' : workspaceForTab(centerTabs.find(tab => tab.id === activeCenterTab));
    const viewingSynthesis = graphMode==='synthesis' && activeCenterTab==='diagram';
    const leftOpen = viewingSynthesis ? synthesisExplorer : explorerOpen;
    const setLeftOpen = viewingSynthesis ? setSynthesisExplorer : setExplorerOpen;
    const viewingVectors = graphMode==='vectors' && activeCenterTab==="diagram";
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

    return (
        <EdgeDisplayProvider>
            <div className="w-screen h-screen flex flex-col bg-[var(--canvas)] overflow-hidden">
                <Navbar
                    generationError={generationError}
                    projectPath={projectPath}
                    onOpenSettings={() => setShowSettings(true)}
                    exampleName={example?.name}
                    saveCopy={saveProject}
                    onGoHome={async () => {
                        if (!discardExample.current()) return;
                        if (projectPath && !await saveProject()) return;
                        setHdlBeside(false);
                        setProjectPath(null);
                        setExample(null);
                        setCenterTabs([{id:'diagram',kind:'diagram',label:'Flowgraph'}]);
                        setActiveCenterTab('diagram');
                        setCaptureInspection(null);
                        setGraphMode('graph');
                        setVectorSets([]);
                        setSignalUnits(false);
                        setVectorInputs({});
                        clearHistory();
                        resetSim();
                        void restoreGeneratedFiles(null);
                        setAppState('welcome');
                    }}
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
                        simSignals={simSignals}
                        simInterpreted={simInterpreted}
                        simInputs={simInputs}
                        inputSignals={inputSignals}
                        isSimulating={isSimulating}
                        tick={(clocks, controls) => {setCaptureInspection(null); return tick(clocks, controls);}}
                        resetSim={() => {setCaptureInspection(null); resetSim();}}
                        setInput={setInput}
                        runBatch={(inputs, options) => {setCaptureInspection(null); return runBatch(inputs, options);}}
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
                        <CenterPane authorizeTests={authorizeTests}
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
                            setModuleName={renameCurrent}
                            isGenerating={isGenerating}
                            hierarchyPath={breadCrumbs.slice(1).flatMap(crumb => crumb.subsystemNodeId ? [crumb.subsystemNodeId] : [])}
                            breadCrumbs={breadCrumbs}
                            removeBreadCrumb={removeBreadCrumb}
                        />
                    </ReactFlowProvider>

                    {/* Right: block + module library */}
                    {workspace === "graph" && !viewingVectors && !viewingSynthesis && !(hdlBeside && activeCenterTab==="diagram") && <RightPanel
                        open={rightOpen}
                        setOpen={setRightOpen}
                        blockDescriptors={blockDescriptors}
                        importBlockFromFile={importBlockFromFile}
                        moduleDescriptors={moduleDescriptors}
                        importModuleFromFile={importModuleFromFile}
                    />}
                </div>

                <BackendLogPanel key={projectPath??"unsaved"} project={projectPath}
                    signals={terminalSignals(centerTabs.find(tab=>tab.id===activeCenterTab),captureInspection,batchResult,tests,currentDesignKey)}/>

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
                            const committed = commitHierarchy(breadCrumbs, graph);
                            const root = breadCrumbs.length > 1 ? {nodes: committed[0].savedNodes, edges: committed[0].savedEdges} : graph;
                            const response = await fetch(`${API_BASE}/api/validate/`, {
                                method: "POST", headers: {"Content-Type": "application/json"},
                                body: JSON.stringify({module: getFlowGraphJson(rootModuleName, root.nodes, root.edges)}),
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
                        setCenterTabs(tabs => tabs.filter(tab => tab.kind !== "waveform"));
                        setActiveCenterTab("diagram");
                        emitter.emit("toast", {type: "success", message: "Generated subsystem updated. Simulation cleared; undo is available."});
                    }} />}

                {showSettings && <SettingsModal onClose={() => setShowSettings(false)} />}
            </div>
        </EdgeDisplayProvider>
    );
};

export default App;
