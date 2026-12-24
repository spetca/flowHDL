import {WireEditContext} from "../../../context/WireEditContext.ts";
import React, { useEffect, useRef, useState } from "react";
import { BaseEdge, EdgeLabelRenderer, EdgeProps, useReactFlow, useStore } from "reactflow";
import { useEdgeDisplay } from "../../../context/EdgeDisplayContext.tsx";
import {useGraphReadOnly} from "../../../context/GraphReadOnlyContext.ts";
import {useJunctions} from "./useJunctions.ts";
import {defaultWirePoints,exampleWirePath,manualWirePoints,roundedOrthogonalPath,snapBend,wireLabel} from "../../../lib/WireRouting.ts";
import {emitter} from "../../../events/Emitter.ts";
import {displayedSignalValue} from "../../../lib/SignalInspection.ts";

const getEdgeStyle = (isValid: boolean, selected: boolean): React.CSSProperties => {
    const stroke = isValid
        ? selected ? "var(--accent)" : "var(--wire)"
        : "#ff4444";

    return {
        stroke,
        strokeWidth: selected ? 2 : 1.5,
        strokeDasharray: isValid ? "none" : "4 4",
        transition: "stroke 0.15s, stroke-width 0.15s",
    };
};

const Edge = (props: EdgeProps) => {
    const readOnly = useGraphReadOnly();
    const { sourceX, sourceY, targetX, targetY, markerEnd, label, selected, id, data } = props;
    const { screenToFlowPosition } = useReactFlow();
    const setEdges = React.useContext(WireEditContext);
    const gridSize = useStore(state => state.snapGrid?.[0] ?? 10);
    const { showNames, showSimValues, showPara, simValueMode } = useEdgeDisplay();
    const isValid = data?.isValid !== false;
    const lanes = data?.parallelization ?? 1;

    const wireName: string = data?.wireName ?? "";

    const signalValue: string | undefined = data?.signalValue;

    const [isEditing, setIsEditing] = useState(false);
    const [editValue, setEditValue] = useState(wireName);

    // Stored bend point (flow coords)
    const centerX: number | undefined = data?.centerX;
    const centerY: number | undefined = data?.centerY;

    const {points,routed,midX,midY} = React.useMemo(() => {
        const start={x:sourceX,y:sourceY}, end={x:targetX,y:targetY};
        if (Number.isFinite(centerX) && Number.isFinite(centerY)) {
            return {points:manualWirePoints(start,end,{x:centerX!,y:centerY!}),routed:false,midX:centerX!,midY:centerY!};
        }
        const route=exampleWirePath(data?._route,start,end);
        const points=route ?? defaultWirePoints(start,end);
        const label=wireLabel(points);
        return {points,routed:!!route,midX:label.x,midY:label.y};
    },[sourceX,sourceY,targetX,targetY,centerX,centerY,data?._route]);
    const {dots:junctions,badge}=useJunctions(props.source,props.sourceHandleId,points);
    const edgePath=roundedOrthogonalPath(points,8,junctions);

    const compilerDiagnostics = (data?.compilerDiagnostics ?? []) as Array<{message: string}>;
    const overview = useStore(state => state.transform[2] < 0.25);
    const edgeStyle = getEdgeStyle(isValid && compilerDiagnostics.length === 0, !!selected);
    // Signal highlights and numeric labels must change on the same frame.
    if (showSimValues) edgeStyle.transition = "none";

    const active = showSimValues && data?.signalNonzero === true;
    const value = displayedSignalValue(String(label), signalValue, simValueMode);
    const parts = value.match(/^(.+?)([+-][^+-]+j)$/);
    if ((active || data?.timingHighlight) && isValid && !compilerDiagnostics.length && !selected) {
        edgeStyle.stroke = "var(--signal)";
        edgeStyle.strokeWidth = 2;
    }

    if (overview) {
        edgeStyle.strokeWidth = selected || data?.timingHighlight ? 9 : 5;
    }

    useEffect(() => {
        if (isEditing) setEditValue(wireName);
    }, [isEditing, wireName]);

    // Draggable bend handle
    const dragRef = useRef<{ x: number; y: number; centerX: number; centerY: number } | null>(null);
    const cleanupDrag = useRef<(() => void) | null>(null);
    useEffect(() => () => cleanupDrag.current?.(), []);

    const onHandleMouseDown = (e: React.MouseEvent) => {
        e.stopPropagation();
        if (readOnly) return;
        emitter.emit('graph_edit_start');
        const flowPos = screenToFlowPosition({ x: e.clientX, y: e.clientY });
        dragRef.current = {
            x: flowPos.x, y: flowPos.y, centerX: centerX ?? midX, centerY: centerY ?? midY,
        };

        const onMouseMove = (mv: MouseEvent) => {
            if (!dragRef.current) return;
            const pos = screenToFlowPosition({ x: mv.clientX, y: mv.clientY });
            const bend = snapBend({x:dragRef.current.centerX + pos.x - dragRef.current.x,
                y:dragRef.current.centerY + pos.y - dragRef.current.y}, gridSize);
            setEdges?.(eds => eds.map(edge =>
                edge.id === id
                    ? { ...edge, data: { ...(edge.data ?? {}), centerY: bend.y, centerX: bend.x } }
                    : edge
            ));
        };

        const onMouseUp = () => {
            dragRef.current = null;
            document.removeEventListener("mousemove", onMouseMove);
            document.removeEventListener("mouseup", onMouseUp);
            cleanupDrag.current = null;
        };

        document.addEventListener("mousemove", onMouseMove);
        document.addEventListener("mouseup", onMouseUp);
        cleanupDrag.current = onMouseUp;
    };

    const onHandleDoubleClick = (e: React.MouseEvent) => {
        e.stopPropagation();
        if (readOnly) return;
        emitter.emit('graph_edit_start');
        setEdges?.(eds => eds.map(edge =>
            edge.id === id
                ? { ...edge, data: { ...(edge.data ?? {}), centerX: undefined, centerY: undefined } }
                : edge
        ));
    };

    const onEdgeDoubleClick = (e: React.MouseEvent) => {
        e.stopPropagation();
        if (readOnly) return;
        setIsEditing(true);
    };

    const sanitizeWireName = (v: string) => v.replace(/[^a-zA-Z0-9_]/g, "");

    const onSaveLabel = () => {
        const sanitized = sanitizeWireName(editValue);
        if (sanitized !== wireName) emitter.emit('graph_edit_start');
        setEdges?.(eds => eds.map(edge =>
            edge.id === id
                ? { ...edge, data: { ...(edge.data ?? {}), wireName: sanitized || undefined } }
                : edge
        ));
        setIsEditing(false);
    };

    const onKeyDown = (e: React.KeyboardEvent) => {
        if (e.key === "Enter") onSaveLabel();
        if (e.key === "Escape") setIsEditing(false);
    };

    // Position wire name close to the source (output port), ~20% from source toward mid
    const nameLabelX = sourceX + (midX - sourceX) * 0.2;
    const nameLabelY = sourceY + (midY - sourceY) * 0.2;

    const hasNameRow = showNames && (wireName || isEditing);

    return (
        <>
            {/* A canvas-colored casing leaves a visible gap at non-connected crossings. */}
            <path data-routing={routed ? "example" : undefined} d={edgePath} fill="none" stroke="var(--canvas)" strokeWidth={6} pointerEvents="none" />
            <BaseEdge path={edgePath} markerEnd={markerEnd} style={edgeStyle} />
            {junctions.map((point,i) =>
                <circle key={i} data-junction="" cx={point.x} cy={point.y} r={4.5} fill={edgeStyle.stroke} pointerEvents="none" />)}
            {showPara && lanes > 1 && (
                <EdgeLabelRenderer>
                    <span data-lane-count={lanes}
                        style={{position: "absolute", transform: `translate(-50%, -100%) translate(${midX}px,${midY - 8}px)`, pointerEvents: "none"}}
                        className="rounded border border-border bg-[var(--surface)] px-1.5 py-0.5 font-mono text-xs text-[var(--text)]">
                        ×{lanes} lanes
                    </span>
                </EdgeLabelRenderer>
            )}
            {compilerDiagnostics.length > 0 && (
                <EdgeLabelRenderer>
                    <div style={{position: "absolute", transform: `translate(-50%, -50%) translate(${midX}px,${midY}px)`, pointerEvents: "none"}}
                        className="w-5 h-5 rounded-full bg-[var(--danger)] text-white text-xs font-bold flex items-center justify-center shadow-lg"
                        title={compilerDiagnostics.map(item => item.message).join("\n")}>!</div>
                </EdgeLabelRenderer>
            )}
            {data?.lateBy && (
                <EdgeLabelRenderer>
                    <span data-late={data.lateBy} style={{position: "absolute", pointerEvents: "none",
                        transform: `translate(-100%, -100%) translate(${targetX - 10}px,${targetY - 2}px)`}}
                        className="alignment-badge rounded px-1 font-mono text-xs" data-alignment="offset">{data.lateBy}</span>
                </EdgeLabelRenderer>
            )}
            {/* Invisible wider path for easier double-clicking */}
            <path
                d={edgePath}
                fill="none"
                stroke="transparent"
                strokeWidth={20}
                onDoubleClick={onEdgeDoubleClick}
                className="react-flow__edge-interaction"
            >
                {data?.wireHint && <title>{data.wireHint}</title>}
            </path>

            {selected && !readOnly && (
                <EdgeLabelRenderer>
                    <div
                        style={{
                            position: "absolute",
                            transform: `translate(-50%, -50%) translate(${midX}px,${midY}px)`,
                            pointerEvents: "all",
                            cursor: "move",
                        }}
                        className="nodrag nopan"
                        data-wire-bend={id}
                        onMouseDown={onHandleMouseDown}
                        onDoubleClick={onHandleDoubleClick}
                        title="Drag in either direction to route on the grid • Double-click to reset"
                    >
                        <div className="w-2.5 h-2.5 rounded-none bg-cyan border border-cyan shadow-[0_0_10px_rgba(0,229,255,0.5)]" />
                    </div>
                </EdgeLabelRenderer>
            )}

            {/* Wire name label — near source (output port), editable on double-click */}
            {hasNameRow && (
                <EdgeLabelRenderer>
                    <div
                        style={{
                            position: "absolute",
                            transform: `translate(-50%, -100%) translate(${nameLabelX}px,${nameLabelY - 4}px)`,
                            pointerEvents: "all",
                        }}
                        className="nodrag nopan"
                        onDoubleClick={onEdgeDoubleClick}
                    >
                        {isEditing ? (
                            <input
                                autoFocus
                                className="tactical-input !w-24 text-center !py-0.5 !px-1"
                                value={editValue}
                                onChange={e => setEditValue(e.target.value.replace(/[^a-zA-Z0-9_]/g, ""))}
                                onBlur={onSaveLabel}
                                onKeyDown={onKeyDown}
                                placeholder="wire_name"
                                spellCheck={false}
                            />
                        ) : (
                            <span className="text-[9px] font-mono px-1.5 py-0.5 rounded-sm bg-black/80 backdrop-blur-sm border border-cyan/30 text-cyan tracking-tight shadow-xl">
                                {wireName}
                            </span>
                        )}
                    </div>
                </EdgeLabelRenderer>
            )}

            {/* Keep bend controls, lane counts and diagnostics accessible. */}
            {(showSimValues && label && badge && !isEditing) && (
                <EdgeLabelRenderer>
                    <div
                        style={{
                            position: "absolute",
                            transform: selected || compilerDiagnostics.length || (showPara && lanes > 1)
                                ? `translate(-50%, 0%) translate(${badge.x}px,${badge.y + 12}px)`
                                : `translate(-50%, -50%) translate(${badge.x}px,${badge.y}px)`,
                            pointerEvents: "auto",
                            display: "flex",
                            gap: 2,
                            alignItems: "center",
                        }}
                        className="nodrag nopan"
                        title={data?.signalDetail}
                        aria-label={data?.signalDetail}
                        tabIndex={0}
                    >
                        <span className="flow-value" data-source={props.source} data-port={props.sourceHandleId} data-active={active} data-sim-value-mode={simValueMode}
                            style={{maxWidth: Math.max(40, badge.width - 20)}}>
                            {parts ? <>{parts[1]}<wbr />{parts[2]}</> : value}
                        </span>
                    </div>
                </EdgeLabelRenderer>
            )}
        </>
    );
};

export default Edge;
