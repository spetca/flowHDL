import ExampleNavigator from './ExampleNavigator.tsx';
import React, { useEffect, useMemo, useState } from "react";
import {uniqueBlockName} from '../../lib/BlockNames.ts';
import {Block} from '../../containers/Block.ts';
import "reactflow/dist/style.css";
import ReactFlow, {
    Background,
    BackgroundVariant,
    Controls,
    Edge as ReactFlowEdge,
    Panel,
    SelectionMode,
    useReactFlow,
} from "reactflow";
import { useEdgeDisplay } from "../../context/EdgeDisplayContext.tsx";
import { keyboardShortcutHooks } from "../../hooks/flowgraph/KeyboardShortcutHooks.ts";
import DefaultNode from "./node/styled/DefaultNode.tsx";
import InputNode from "./node/styled/InputNode.tsx";
import OutputNode from "./node/styled/OutputNode.tsx";
import { TGraphProps } from "../../types/TGraphProps.ts";
import { edgePresentation } from "../../lib/EdgePresentation.ts";
import { BreadCrumbs } from "../controls/BreadCrumbs.tsx";
import { emitter } from "../../events/Emitter.ts";
import { TReactFlowNode } from "../../types/TReactFlowNode.ts";
import Edge from "./edges/Edge.tsx";
import SubsystemPanel from "./SubsystemPanel.tsx";
import type {CompilerDiagnostic} from "../../lib/ApiDiagnostics.ts";
import {diagnosticsAtLevel, type VisibleDiagnostic} from "../../lib/GraphDiagnostics.ts";
import {inspectedLibrary} from "../../lib/LibrarySubsystem.ts";
import {GraphReadOnlyContext} from "../../context/GraphReadOnlyContext.ts";
import BlockSearch from "./BlockSearch.tsx";
import {snapBlockPosition} from "../../lib/BlockSearch.ts";
import registry from "../../lib/Registry.ts";
import SynthesisPanel from './SynthesisPanel.tsx';
import SimulationDisplayControls from './SimulationDisplayControls.tsx';
import type {TModuleConfig} from '../../types/TModuleConfig.ts';

// This serves as a lookup bridge to render nodes....might even be a way to replace registry...could experiment with
// adding to it using useState. in the meantime, need to pay attention to how its created so that Node class correctly
// spins itself up.
export const nodeTypes = {
    'defaultNode': DefaultNode,
    'inputNode': InputNode,
    'outputNode': OutputNode,
};

const edgeTypes = {
    default: Edge,
};

const defaultEdgeOptions = {
    type: "default",
    animated: false,
};

const groupDiagnostics = (items: VisibleDiagnostic[], key: (item: VisibleDiagnostic) => string | undefined) => {
    const result = new Map<string, VisibleDiagnostic[]>();
    for (const item of items) {
        const id = key(item);
        if (id) result.set(id, [...(result.get(id) ?? []), item]);
    }
    return result;
};

const ToggleBtn = ({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) => (
    <button
        onClick={onClick}
        aria-pressed={active}
        className={`text-xs px-2 py-1 rounded border transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--accent)] ${active
            ? "bg-cyan/10 text-cyan border-cyan/50"
            : "bg-[var(--surface)] text-[var(--muted)] border-border hover:text-[var(--text)]"
            }`}
    >
        {children}
    </button>
);

const GRID_PRESETS = [10, 5, 1] as const;
const VERILOG_ID = /^[a-zA-Z_][a-zA-Z0-9_]*$/;

const DesignControls = ({hdlState, addBlock, moduleName, setModuleName, generateHDL, isGenerating, readOnly}: {
    hdlState:TGraphProps["hdlState"]; addBlock:()=>void;
    moduleName: string; setModuleName: (value: string) => void; generateHDL: () => void; isGenerating: boolean;
    readOnly: boolean;
}) => (
    <div className="flex flex-wrap items-center gap-2">
        {!readOnly && <button className="rounded border border-border px-2 py-1 text-cyan" onClick={addBlock} title="Search blocks or double-click the canvas">+ Block</button>}
        <span className="text-xs text-[var(--muted)]">Module</span>
        <input aria-label="Verilog module name" value={moduleName} readOnly={readOnly}
            onChange={event => setModuleName(event.target.value.replace(/[^a-zA-Z0-9_]/g, ""))}
            className={`w-32 rounded border bg-black/20 px-2 py-1 font-mono text-xs outline-none focus:border-cyan/60 ${
                moduleName && VERILOG_ID.test(moduleName) ? "border-border text-gray-200" : "border-red-500/60 text-red-400"
            }`} />
        {hdlState!=="HDL up to date" && hdlState!=="Checking HDL…" && <button onClick={generateHDL} disabled={isGenerating || !VERILOG_ID.test(moduleName)}
            className="rounded border border-cyan/40 bg-cyan/10 px-3 py-1 text-[10px] font-bold uppercase tracking-widest text-cyan hover:bg-cyan/15 disabled:cursor-not-allowed disabled:opacity-50">
            {isGenerating ? "Generating…" : hdlState==="HDL out of date" ? "Update HDL" : "Generate HDL"}
        </button>}
    </div>
);

const EdgeDisplayControls = ({ gridSize, setGridSize }: { gridSize: number; setGridSize: (n: number) => void }) => {
    const { showParams, setShowParams, showNames, setShowNames, showTypes, setShowTypes, showPara, setShowPara, showSimValues, setShowSimValues } = useEdgeDisplay();
    return (
        <div aria-label="Display & grid" className="flex flex-wrap items-center gap-2">
            <span className="text-[9px] text-gray-500 font-bold uppercase tracking-widest mr-1">Signal Display</span>
            <ToggleBtn active={showNames} onClick={() => setShowNames(!showNames)}>Names</ToggleBtn>
            <ToggleBtn active={showTypes} onClick={() => setShowTypes(!showTypes)}>Types</ToggleBtn>
            <ToggleBtn active={showPara} onClick={() => setShowPara(!showPara)}>Lanes</ToggleBtn>
            <ToggleBtn active={showSimValues} onClick={() => setShowSimValues(!showSimValues)}>Sim</ToggleBtn>
            <ToggleBtn active={showParams} onClick={() => setShowParams(!showParams)}>Parameters</ToggleBtn>
            <div className="w-px h-4 bg-border/50 mx-1" />
            <span className="text-[9px] text-gray-500 font-bold uppercase tracking-widest">Grid</span>
            {GRID_PRESETS.map(g => (
                <ToggleBtn key={g} active={gridSize === g} onClick={() => setGridSize(g)}>{g}</ToggleBtn>
            ))}
        </div>
    );
};

const Graph = ({
    searchEntries,
    beforeInsert,
    nodes,
    edges,
    setNodes,
    setEdges,
    onNodesChange,
    onEdgesChange,
    onConnect,
    onDragOver,
    generateHDL,
    hdlState,
    moduleName,
    setModuleName,
    isGenerating,
    onNodeDragStart,
    onNodeDragStop,
    hierarchyPath, synthesisRoot, showTimingNode,
    breadCrumbs,
    removeBreadCrumb,
}: TGraphProps & {synthesisRoot:TModuleConfig;showTimingNode:(ids:string[])=>void}) => {
    const [paths,highlight]=useState<string[][]>([]);
    const focusIds=useMemo(()=>new Set(paths.filter(p=>p.length>hierarchyPath.length &&
        hierarchyPath.every((id,i)=>id===p[i])).map(p=>p[hierarchyPath.length])),[paths,hierarchyPath]);
    const [toolbarTab,setToolbarTab] = useState<'design'|'view'|'synthesis'>('design');
    const library = inspectedLibrary(breadCrumbs);
    const readOnly = !!library;
    const selectedLibrary = nodes.filter(node => node.selected).length === 1
        ? nodes.find(node => node.selected && node.data.libraryLink?.state === "linked") : undefined;
    const [gridSize, setGridSize] = useState(10);
    const [compilerDiagnostics, setCompilerDiagnostics] = useState<CompilerDiagnostic[]>([]);
    const [dismissedDiagnostics,setDismissedDiagnostics] = useState('');
    const {fitView, screenToFlowPosition} = useReactFlow();
    const canvas = React.useRef<HTMLDivElement>(null);
    const [search, setSearch] = useState<{x: number; y: number; position: {x: number; y: number}} | null>(null);
    const addBlock = () => {
        const bounds=canvas.current?.getBoundingClientRect();
        if (!bounds) return;
        const x=bounds.width/2, y=bounds.height/2;
        setSearch({x:Math.max(0,x-160), y:Math.max(0,y-160),
            position:snapBlockPosition(screenToFlowPosition({x:bounds.left+x-60,y:bounds.top+y-40}),gridSize)});
    };
    const scope = hierarchyPath.join("/");
    useEffect(() => {setSearch(null);}, [scope, readOnly]);
    useEffect(() => {
        const handler = (value: unknown) => setCompilerDiagnostics(
            Array.isArray(value) ? value as CompilerDiagnostic[] : [],
        );
        emitter.on("compiler_diagnostics", handler);
        return () => { emitter.off("compiler_diagnostics", handler); };
    }, []);
    const visibleDiagnostics = useMemo(() => diagnosticsAtLevel(
        compilerDiagnostics, hierarchyPath, new Set(nodes.map(node => node.id)),
    ), [compilerDiagnostics, hierarchyPath, nodes]);
    const diagnosticKey=JSON.stringify([scope,visibleDiagnostics]);
    const nodeDiagnostics = useMemo(() => groupDiagnostics(
        visibleDiagnostics, item => item.focusNodeId,
    ), [visibleDiagnostics]);
    const edgeDiagnostics = useMemo(() => groupDiagnostics(
        visibleDiagnostics.filter(item => !item.descendant), item => item.focusEdgeId,
    ), [visibleDiagnostics]);
    const displayNodes = useMemo(() => nodes.map(node => {
        const items = nodeDiagnostics.get(node.id);
        return {...node, style:focusIds.has(node.id)?{...node.style,outline:'3px solid var(--signal)',outlineOffset:5}:node.style, draggable: readOnly ? false : node.draggable, connectable: readOnly ? false : node.connectable,
            data: {...node.data, _compilerDiagnostics: items ?? []}};
    }), [nodes, nodeDiagnostics, readOnly, focusIds]);
    const displayEdges = useMemo(() => edges.map(edge => {
        const items = edgeDiagnostics.get(edge.id);
        return {...edge, data: {...edge.data, ...edgePresentation(edge, nodes), compilerDiagnostics: items ?? []}};
    }), [edges, nodes, edgeDiagnostics]);

    const focusDiagnostic = (diagnostic: VisibleDiagnostic) => {
        const node = nodes.find(item => item.id === diagnostic.focusNodeId);
        setNodes(current => current.map(item => ({...item, selected: item.id === diagnostic.focusNodeId})));
        setEdges(current => current.map(item => ({...item, selected: item.id === diagnostic.focusEdgeId})));
        if (node) fitView({nodes: [node], padding: 0.8, duration: 250});
        if (diagnostic.descendant && node?.data.graph) {
            emitter.emit("drill_into", {...node.data, graph: node.data.graph, _nodeId: node.id});
        }
    };

    // This exists here rather than app level due to its dependency on ReactFlowProvider
    keyboardShortcutHooks({
        readOnly,
        beforeInsert,
        setNodes,
        setEdges,
        generateHDL,
    });

    return (
        <GraphReadOnlyContext.Provider value={readOnly}>
        <div className="flex h-full min-h-0 flex-col">
            <div className="z-10 flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-border bg-[var(--surface)] px-3 py-2" aria-label="Graph toolbar">
                <div aria-label="Workspace tools" className="flex gap-1">
                    {(['design','view','synthesis'] as const).map(tab => <button key={tab} aria-pressed={toolbarTab===tab}
                        onClick={() => setToolbarTab(tab)} className={`rounded px-3 py-2 text-xs capitalize ${toolbarTab===tab ? 'bg-cyan/10 text-cyan' : 'text-[var(--text)] hover:bg-cyan/5'}`}>{tab}</button>)}
                </div>
                {toolbarTab==='design' && <DesignControls hdlState={hdlState} addBlock={addBlock} moduleName={moduleName} setModuleName={setModuleName} generateHDL={generateHDL} isGenerating={isGenerating} readOnly={readOnly} />}
                {toolbarTab==='view' && <EdgeDisplayControls gridSize={gridSize} setGridSize={setGridSize} />}
                <SimulationDisplayControls />
            </div>
            <div hidden={toolbarTab!=='synthesis'}>
                <SynthesisPanel active={toolbarTab==='synthesis'} module={synthesisRoot}
                    highlight={highlight} show={showTimingNode}/>
            </div>
            {library && <div role="status" className="border-b border-border bg-[var(--surface)] px-3 py-2 text-xs text-[var(--text)]">
                Inspecting linked library · {library.libraryId} · {library.revision.slice(7, 19)}.
                Return to its parent and select “Break library link” to edit this instance.
            </div>}
            {!readOnly && selectedLibrary && <div className="flex items-center gap-3 border-b border-border bg-[var(--surface)] px-3 py-2 text-xs text-[var(--text)]">
                <span>Linked library · {selectedLibrary.data.libraryLink?.libraryId}</span>
                {selectedLibrary.data.libraryLink?.generator && <button className="rounded border border-border px-3 py-1 hover:text-cyan focus-visible:outline" onClick={() => emitter.emit("configure_generator", selectedLibrary.id)}>
                    Configure generator
                </button>}
                <button className="rounded border border-border px-3 py-1 hover:text-cyan focus-visible:outline" onClick={() => emitter.emit("detach_library", selectedLibrary.id)}>
                    Break library link
                </button>
                <span>Keeps the internal graph; changes only this instance. Undo available here.</span>
            </div>}
            <div ref={canvas} className="relative min-h-0 flex-1" onDoubleClick={event => {
                if (readOnly || !(event.target instanceof Element) || !event.target.classList.contains("react-flow__pane")) return;
                event.preventDefault();
                const bounds = event.currentTarget.getBoundingClientRect();
                setSearch({x: Math.max(0, Math.min(event.clientX - bounds.left, bounds.width - 320)),
                    y: Math.max(0, Math.min(event.clientY - bounds.top, bounds.height - 320)),
                    position: snapBlockPosition(screenToFlowPosition({x: event.clientX, y: event.clientY}), gridSize)});
            }}>
        <ReactFlow
            nodes={displayNodes}
            edges={displayEdges}
            onNodesChange={readOnly ? changes => onNodesChange(changes.filter(change => change.type === "select" || change.type === "dimensions")) : onNodesChange}
            onEdgesChange={readOnly ? changes => onEdgesChange(changes.filter(change => change.type === "select")) : onEdgesChange}
            onConnect={readOnly ? undefined : onConnect}
            onDrop={event => {
                event.preventDefault();
                if(readOnly) return;
                try {
                    const payload=event.dataTransfer.getData('application/json');
                    if(!payload) return;
                    const {registryKey}=JSON.parse(payload);
                    const block=registry.get(registryKey)();
                    beforeInsert();
                    const position=snapBlockPosition(screenToFlowPosition({x:event.clientX,y:event.clientY}),gridSize);
                    setNodes(current => [...current,{id:`${block.id}_${crypto.randomUUID()}`,position,
                        type:block.type || 'defaultNode',data:new Block({...block,name:uniqueBlockName(block.name,current)})}]);
                } catch(error) {emitter.emit('toast',{type:'error',message:`Unable to insert library block: ${String(error)}`});}
            }}
            onDragOver={onDragOver}
            onNodeDragStart={onNodeDragStart}
            // ReactFlow's zero threshold starts a drag (and undo entry) on selection clicks.
            nodeDragThreshold={3}
            onNodeDragStop={onNodeDragStop}
            nodeTypes={nodeTypes}
            edgeTypes={edgeTypes}
            defaultEdgeOptions={defaultEdgeOptions}
            fitView
            minZoom={0.01}
            fitViewOptions={{padding: 0.1, minZoom: 0.01}}
            selectionMode={SelectionMode.Partial}
            deleteKeyCode={readOnly ? null : ["Backspace", "Delete"]}
            nodesDraggable={!readOnly}
            nodesConnectable={!readOnly}
            multiSelectionKeyCode={["Control", "Meta"]}
            panOnDrag={true}
            selectionOnDrag={true}
            panOnScroll={true}
            zoomOnScroll={true}
            zoomOnPinch={true}
            zoomOnDoubleClick={false}
            selectNodesOnDrag={true}
            snapToGrid={true}
            snapGrid={[gridSize, gridSize]}
            className="w-full h-full"
            style={{ backgroundColor: "var(--canvas)" }}
        >
            <Background
                variant={BackgroundVariant.Dots}
                gap={gridSize}
                size={Math.min(1, gridSize / 5)}
                color="var(--grid)"
            />
            <Panel position="top-left" className="m-3"><BreadCrumbs breadCrumbs={breadCrumbs} removeBreadCrumb={removeBreadCrumb} /></Panel>
            {visibleDiagnostics.length > 0 && (
                <Panel position="top-right" className="m-2 w-[min(420px,36vw)]" aria-live="polite">
                    {dismissedDiagnostics===diagnosticKey ? <button
                        onClick={() => setDismissedDiagnostics('')}
                        className="rounded border border-border bg-[var(--surface)] px-3 py-2 text-xs text-[var(--text)] shadow-sm">
                        {visibleDiagnostics.length} design issue{visibleDiagnostics.length === 1 ? '' : 's'} · Show
                    </button> : <div className="rounded border border-[var(--danger)]/60 bg-panel/95 shadow-xl backdrop-blur p-2">
                        <div className="flex items-center justify-between gap-2 mb-1.5">
                            <span className="text-xs font-semibold text-[var(--danger)]">
                                {visibleDiagnostics.length} design {visibleDiagnostics.length === 1 ? "issue" : "issues"}
                            </span>
                            <button className="text-xs text-gray-500 hover:text-gray-200" onClick={() => setDismissedDiagnostics(diagnosticKey)}>
                                Dismiss
                            </button>
                        </div>
                        <div className="max-h-40 overflow-y-auto flex flex-col gap-1">
                            {visibleDiagnostics.map((item, index) => (
                                <button key={`${item.code}-${item.edgeId ?? item.nodeId}-${index}`}
                                    onClick={() => focusDiagnostic(item)}
                                    className="text-left rounded px-2 py-1.5 bg-black/10 hover:bg-black/20 border border-transparent hover:border-[var(--danger)]/40">
                                    <span className="block text-xs font-mono text-[var(--danger)]">
                                        {item.edgeId ? `Wire ${item.edgeId}` : item.nodeId ?? item.code}
                                        {item.descendant ? " · inside subsystem" : item.portId ? ` → ${item.portId}` : ""}
                                    </span>
                                    <span className="block text-xs text-gray-400 line-clamp-2">{item.message}</span>
                                </button>
                            ))}
                        </div>
                    </div>}
                </Panel>
            )}
            {!readOnly && <SubsystemPanel setNodes={setNodes as any} setEdges={setEdges as any} />}
            <ExampleNavigator key={scope} />
            <Controls
                className="bg-panel border-border fill-white"
                showInteractive={!readOnly}
                fitViewOptions={{ padding: 0.1, minZoom: 0.01 }}
            />
        </ReactFlow>
            {search && !readOnly && <BlockSearch entries={searchEntries} x={search.x} y={search.y}
                onClose={() => setSearch(null)} onSelect={key => {
                    try {
                        const block = registry.get(key)();
                        const node = {id: `${block.id}_${crypto.randomUUID()}`, position: search.position,
                            data: block, type: block.type || "defaultNode", selected: true};
                        beforeInsert();
                        setNodes(current => [...current.map(item => ({...item, selected: false})),
                            {...node, data: new Block({...block, name: uniqueBlockName(block.name, current)})}]);
                        setEdges(current => current.map(item => ({...item, selected: false})));
                        setSearch(null);
                    } catch (error) {
                        emitter.emit("toast", {type: "error", message: `Unable to insert block: ${String(error)}`});
                    }
                }} />}
            </div>
        </div>
        </GraphReadOnlyContext.Provider>
    );
};

export default Graph;
