import React, {useEffect} from "react";
import {prepareGraphPaste} from '../../lib/GraphClipboard.ts';
import {Edge, getConnectedEdges, useReactFlow} from "reactflow";
import {TReactFlowNode} from "../../types/TReactFlowNode.ts";
import {emitter} from '../../events/Emitter.ts';
import {isViewLibraryShortcut} from '../../lib/ModuleInteraction.ts';

const isFitView = (event: KeyboardEvent) =>
    event.key === " " || event.code === "Space";

const isZoomIn = (event: KeyboardEvent) =>
    (event.ctrlKey || event.metaKey) && (event.key === "+" || event.key === "=");

const isZoomOut = (event: KeyboardEvent) =>
    (event.ctrlKey || event.metaKey) && event.key === "-";

const isGenerateHdl = (event: KeyboardEvent) =>
    (event.ctrlKey || event.metaKey) && event.key === "d";

const isCopy = (event: KeyboardEvent) =>
    (event.ctrlKey || event.metaKey) && event.key === "c";

const isPaste = (event: KeyboardEvent) =>
    (event.ctrlKey || event.metaKey) && event.key === "v";

type TKeyboardShortcutProps = {
    readOnly?: boolean
    beforeInsert?: () => void
    setNodes: React.Dispatch<React.SetStateAction<TReactFlowNode[]>>
    setEdges: React.Dispatch<React.SetStateAction<Edge[]>>
    generateHDL: () => void
}

export const keyboardShortcutHooks = ({
                                          setNodes,
                                          setEdges,
                                          generateHDL,
                                          beforeInsert,
                                          readOnly = false
                                      }: TKeyboardShortcutProps) => {
    const {fitView, zoomIn, zoomOut, getNodes, getEdges} = useReactFlow();

    useEffect(() => {
        const handleKeyDown = (event: KeyboardEvent) => {
            if (event.target instanceof HTMLElement && event.target.closest('input, textarea, select, [contenteditable="true"], .monaco-editor')) return;
            if (isViewLibraryShortcut(event)) {
                if (event.target instanceof HTMLElement && event.target.closest('[role="dialog"], [role="tree"]')) return;
                const selected = getNodes().filter(node => node.selected);
                if (selected.length === 1 && selected[0].data.graph) {
                    event.preventDefault();
                    emitter.emit('drill_into', {...selected[0].data, _nodeId: selected[0].id});
                }
                return;
            }
            if (isFitView(event)) {
                event.preventDefault();
                fitView({padding: 0.1});
            }

            if (isZoomIn(event)) {
                event.preventDefault();
                zoomIn();
            }

            if (isZoomOut(event)) {
                event.preventDefault();
                zoomOut();
            }

            if (isGenerateHdl(event)) {
                event.preventDefault();
                generateHDL();
            }

            if (isCopy(event)) {
                const selectedNodes = getNodes().filter((node) => node.selected);
                if (selectedNodes.length === 0) return;

                const selectedEdges = getConnectedEdges(selectedNodes, getEdges()).filter(
                    (edge) =>
                        selectedNodes.some((node) => node.id === edge.source) &&
                        selectedNodes.some((node) => node.id === edge.target)
                );

                const clipboard = {
                    nodes: selectedNodes,
                    edges: selectedEdges,
                };

                localStorage.setItem("flowClipboard", JSON.stringify(clipboard));
            }

            if (isPaste(event) && !readOnly) {
                try {
                    const rawClipboardContents = localStorage.getItem("flowClipboard");
                    if (rawClipboardContents === null) {
                        console.log('Nothing on clipboard.');
                        return;
                    }
                    const pasted = prepareGraphPaste(rawClipboardContents, getNodes() as TReactFlowNode[], getEdges());
                    if (!pasted.nodes.length) return;
                    event.preventDefault();
                    beforeInsert?.();
                    setNodes(nodes => [...nodes.map(node => ({...node, selected: false})), ...pasted.nodes]);
                    setEdges(edges => [...edges.map(edge => ({...edge, selected: false})), ...pasted.edges]);
                } catch (error) {
                    console.error("Failed to paste nodes:", error);
                    emitter.emit('toast', {type: 'error', message: `Cannot paste blocks: ${error instanceof Error ? error.message : 'invalid clipboard'}`});
                }
            }
        };

        document.addEventListener("keydown", handleKeyDown);
        return () => document.removeEventListener("keydown", handleKeyDown);
    }, [
        getNodes,
        getEdges,
        beforeInsert,
        setNodes,
        setEdges,
        readOnly,
        generateHDL
    ]);
};
