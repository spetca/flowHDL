import React, { memo, useCallback, useEffect, useState } from "react";
import LatexIcon from "../../general/LatexIcon.tsx";
import { NodeTitle } from "./NodeTitle";
import { NodePorts } from "./NodePorts";
import { TNodeStyleProps } from "../../../types/TNodeStyleProps.ts";
import { TNodeRenderProps } from "../../../types/TReactFlowNode.ts";
import BlockDetail from "../../blocks/BlockDetail.tsx";
import {moduleDoubleClickAction} from '../../../lib/ModuleInteraction.ts';
import { BlockHooks } from "../../../hooks/blocks/BlockHooks.ts";
import { NodeParameters } from "./NodeParameters.tsx";
import { emitter } from "../../../events/Emitter.ts";
import { TNodeUpdatePayload } from "../../../types/TNodeUpdatePayload.ts";
import {LibraryBadge} from "./LibraryBadge.tsx";
import {blockLatencyLabel, portDisplayName} from "../../../lib/BlockPresentation.ts";
import {getBlockContract} from "../../../lib/BlockContracts.ts";
import {formatPortType} from "../../../lib/PortType.ts";
import {useEdgeDisplay} from "../../../context/EdgeDisplayContext.tsx";
import {NodeResizer, useStore} from "reactflow";
import {useGraphReadOnly} from "../../../context/GraphReadOnlyContext.ts";
import {fitBoundaryNodeSize, fitNodeSize, portRows, snapSize} from "../../../lib/NodeLayout.ts";

const Node = ({ options, styles }: { options: TNodeRenderProps; styles: TNodeStyleProps }) => {
    const {
        name,
        setName,
        inputPorts,
        setInputPort,
        outputPorts,
        setOutputPort,
        params,
        setParam,
    } = BlockHooks(options.id, options.data);

    const [isConfigOpen, setIsConfigOpen] = useState(false);
    const {showTypes, showParams} = useEdgeDisplay();
    const readOnly = useGraphReadOnly();
    const userSize = useStore(state => state.nodeInternals.get(options.id)?.style);
    const hasGraph = !!options.data.graph;

    const handleDoubleClick = useCallback((e: any) => {
        e.preventDefault();
        e.stopPropagation();
        const action = moduleDoubleClickAction(options.data, readOnly);
        if (action === 'configure') {
            emitter.emit('configure_generator', options.id);
        } else if (action === 'open' && options.data.graph) {
            emitter.emit("drill_into", { ...options.data, graph: options.data.graph, _nodeId: options.id });
        } else {
            setIsConfigOpen(prev => !prev);
        }
    }, [options.id, options.data, readOnly]);

    const isPort = options.data.id === "inPort" || options.data.id === "outPort";
    const compilerDiagnostics = ((options.data as any)._compilerDiagnostics ?? []) as Array<{message: string; descendant?: boolean}>;

    // Dynamic icon: substitute param values for known blocks
    const dynamicIcon = (() => {
        const blockId = options.data.id as string;
        const getParam = (id: string) => params.find((p: any) => p.id === id)?.value;
        if (blockId === "delay") {
            const d = getParam("delay") ?? 1;
            return `z^{-${d}}`;
        }
        if (blockId === "gain") {
            const k = getParam("gain") ?? 1;
            return String(k);
        }
        return options.data.icon;
    })();

    // Scale node height to fit port count
    const maxPorts = Math.max(inputPorts.length, outputPorts.length);
    const inputLabels = inputPorts.map((port, i) => portDisplayName(options.data.id, port, "input", i, options.data.graph));
    const outputLabels = outputPorts.map((port, i) => portDisplayName(options.data.id, port, "output", i, options.data.graph));
    const labeledLayout = !isPort && !styles.hidePortName && [...inputLabels, ...outputLabels].some(Boolean);
    const rows = portRows(maxPorts, labeledLayout, userSize);
    const baseHeight = typeof styles.shape.height === "number" ? styles.shape.height : 40;
    const parameterCount = showParams ? params.length : 0;
    const autoSize = isPort ? fitBoundaryNodeSize(name) : fitNodeSize(typeof styles.shape.width === 'number' ? styles.shape.width : 120,
        rows.height, baseHeight, labeledLayout ? [...inputLabels, ...outputLabels] : [],
        showTypes ? [...inputPorts, ...outputPorts].map(formatPortType) : [], parameterCount);
    const shapeStyle = {...styles.shape,
        width: typeof userSize?.width === 'number' ? Math.max(autoSize.width, userSize.width) : autoSize.width,
        height: typeof userSize?.height === 'number' ? Math.max(autoSize.height, userSize.height) : autoSize.height,
        ...(isPort ? {borderRadius: 999} : {})};
    const boundaryAnchor = Math.round(shapeStyle.height / 20) * 10;

    // Borders change the containing block's coordinate origin (and selection used
    // to change their width). Inset outlines leave port geometry on the grid.
    const classes = `relative border-0 bg-[var(--node)] transition-shadow duration-150 rounded-sm group overflow-visible ${isPort ? 'shadow-sm' : 'shadow-2xl'}`;
    const classForSelected = compilerDiagnostics.length > 0
        ? "outline outline-2 -outline-offset-2 outline-[var(--danger)] shadow-[0_0_15px_color-mix(in_srgb,var(--danger)_30%,transparent)]"
        : options.selected
        ? "outline outline-2 -outline-offset-2 outline-cyan shadow-[0_0_15px_rgba(0,229,255,0.3)]"
        : "outline outline-1 -outline-offset-1 outline-[#6b8aaa] hover:outline-[#a0bcd8]";

    useEffect(() => {
        const handler = (payload: TNodeUpdatePayload) => {
            if (payload.id === options.id) {
                emitter.emit('node_update', payload);
            }
        };
        emitter.on("block_update", handler);
        return () => { emitter.off("block_update", handler); };
    }, []);

    return (
        <>
            <div
                className={`${classes} ${classForSelected}${hasGraph ? " cursor-zoom-in" : ""}`}
                style={shapeStyle}
                data-boundary-kind={isPort ? options.data.id : undefined}
                onDoubleClick={handleDoubleClick}
                title={hasGraph ? (moduleDoubleClickAction(options.data, readOnly) === 'configure'
                    ? 'Double-click to configure · Ctrl/⌘ L to view library'
                    : 'Double-click or Ctrl/⌘ L to open subsystem') : undefined}
            >
                <NodeResizer isVisible={!!options.selected && !readOnly} minWidth={autoSize.width} minHeight={autoSize.height}
                    color="var(--accent)" onResizeStart={() => emitter.emit('graph_edit_start')}
                    onResizeEnd={(_, size) => emitter.emit('node_resize_end', {id:options.id, width:snapSize(size.width,autoSize.width), height:snapSize(size.height,autoSize.height)})} />
                {compilerDiagnostics.length > 0 && (
                    <span className="absolute -top-2 -right-2 z-20 min-w-5 h-5 px-1 rounded-full bg-[var(--danger)] text-white text-xs font-bold flex items-center justify-center"
                        title={compilerDiagnostics.map(item => item.message).join("\n")}>
                        {compilerDiagnostics.length}
                    </span>
                )}
                {!isPort && <NodeTitle name={name} latency={blockLatencyLabel(getBlockContract(options.data.id), params)} />}
                {hasGraph && <LibraryBadge link={options.data.libraryLink} />}
                <div className={`absolute left-0 right-0 flex items-center justify-center pointer-events-none ${labeledLayout ? "top-1 h-6" : "top-0"}`}
                    style={isPort ? {top: boundaryAnchor, transform: 'translateY(-50%)'} : labeledLayout ? undefined : {bottom:parameterCount ? parameterCount * 14 + 12 : 0}}>
                    {isPort
                        ? <div className="flex flex-col items-center max-w-full px-2 text-xs text-cyan">
                            <span className="font-semibold max-w-full truncate" title={name}>{name}</span>
                          </div>
                        : labeledLayout ? <span className="text-xs font-semibold text-[var(--text)]">{options.data.id === "ram" ? "RAM" : options.data.id === "rom" ? "ROM" : name}</span> : <LatexIcon icon={dynamicIcon} />
                    }
                </div>
                {isPort && showTypes && <span className="absolute top-full left-1/2 -translate-x-1/2 mt-1 whitespace-nowrap node-port-type font-mono text-cyan pointer-events-none" style={{fontSize:9}}>
                    {formatPortType((inputPorts[0] ?? outputPorts[0]) || {})}
                </span>}
                <NodePorts port={inputPorts} type="target" hidePortName={isPort || !!styles.hidePortName} labels={inputLabels} labeledLayout={labeledLayout} anchorY={isPort ? () => boundaryAnchor : rows.y} />
                <NodePorts port={outputPorts} type="source" hidePortName={isPort || !!styles.hidePortName} labels={outputLabels} labeledLayout={labeledLayout} anchorY={isPort ? () => boundaryAnchor : rows.y} />
                <NodeParameters params={params} />
            </div>

            <BlockDetail
                blockTypeId={options.data.id as string}
                description={options.data.description}
                name={name}
                setName={setName}
                inputPorts={inputPorts}
                setInputPort={setInputPort}
                outputPorts={outputPorts}
                setOutputPort={setOutputPort}
                params={params}
                setParam={setParam}
                isOpen={isConfigOpen}
                onClose={() => setIsConfigOpen(false)}
            />
        </>
    );
};

export default memo(Node);
