import React, {useEffect, useState} from "react";
import {Edge} from "reactflow";
import type {TParam} from "../../types/TBlockProps.ts";
import {TBreadCrumb} from "../../types/TBreadCrumb.ts";
import {TBatchResult, sanitizeIdentifier, signalName} from "../../hooks/simulation/SimulationHooks.ts";
import {commitHierarchy} from "../../lib/HierarchyEditing.ts";

type TBreadCrumbHookProps = {
    setNodes: React.Dispatch<React.SetStateAction<any[]>>
    setEdges: React.Dispatch<React.SetStateAction<Edge[]>>
    setModuleName: React.Dispatch<React.SetStateAction<string>>
}

type TBreadCrumbHookProps2 = TBreadCrumbHookProps & {
    moduleName: string
    nodesRef: React.MutableRefObject<any[]>
    edgesRef: React.MutableRefObject<Edge[]>
}

// Propagate innerNodes/innerEdges from the deepest drill level all the way up to root.
// Each level writes into its parent's savedNodes so rootNodes always reflects the latest edits.
function _commitToParent(prev: TBreadCrumb[], innerNodes: any[], innerEdges: Edge[]): TBreadCrumb[] {
    return commitHierarchy(prev, {nodes: innerNodes, edges: innerEdges});
}

export const breadCrumbHooks = ({setNodes, setEdges, setModuleName, moduleName, nodesRef, edgesRef}: TBreadCrumbHookProps2) => {
    const [breadCrumbs, setBreadCrumbs] = useState<TBreadCrumb[]>([{
        moduleName,
        level: 0,
        savedNodes: [],
        savedEdges: [],
    }]);

    // Keep the root crumb label in sync with moduleName when not drilled in
    useEffect(() => {
        setBreadCrumbs(prev => {
            if (prev.length !== 1) return prev; // drilled in — don't touch
            return [{ ...prev[0], moduleName }];
        });
    }, [moduleName]);

    const drillInto = (params: {
        currentNodes: any[];
        currentEdges: Edge[];
        currentModuleName: string;
        targetNodes: any[];
        targetEdges: Edge[];
        targetName: string;
        subsystemNodeId: string;
        batchResult: TBatchResult | null;
    }) => {
        const {currentNodes, currentEdges, currentModuleName, targetNodes, targetEdges, targetName, subsystemNodeId, batchResult} = params;

        // Build a map: subsystem input signal name → parent signal name
        // The subsystem node's inputPorts have ids like "in_0", "in_1".
        // The parent edges connect parent sources to those handles.
        // The parent signal name is resolved from the source node/handle the same
        // way SimulationHooks does (wireName > node name > nodeId_portId).
        const parentSignalMap: Record<string, string> = {};
        if (batchResult) {
            const subsystemNode = currentNodes.find((n: any) => n.id === subsystemNodeId);
            const inputPorts: any[] = subsystemNode?.data?.inputPorts ?? [];
            inputPorts.forEach((port: any) => {
                // Find the parent edge whose target is the subsystem and targetHandle matches this port
                const edge = currentEdges.find((e: any) => e.target === subsystemNodeId && e.targetHandle === port.id);
                if (!edge) return;
                // Resolve parent signal name (mirrors resolveSignalName in SimulationHooks)
                const srcNode = currentNodes.find((n: any) => n.id === edge.source);
                const wireName = (edge.data as any)?.wireName;
                let parentSigName: string;
                if (wireName) {
                    parentSigName = sanitizeIdentifier(wireName);
                } else if (srcNode?.data?.name) {
                    parentSigName = sanitizeIdentifier(srcNode.data.name);
                } else {
                    parentSigName = signalName(edge.source, edge.sourceHandle ?? "");
                }
                // Subsystem input signal name (inner boundary node name)
                // The inner inputNode has name like "in0" / "in1" matching port.name
                const subSigName = sanitizeIdentifier(port.name || port.id);
                parentSignalMap[subSigName] = parentSigName;
            });
        }

        setBreadCrumbs(prev => {
            const level = prev.length;
            // Save current state into the last breadcrumb, then push new one
            const updated = [...prev];
            updated[level - 1] = {
                ...updated[level - 1],
                savedNodes: currentNodes,
                savedEdges: currentEdges,
                moduleName: currentModuleName,
            };
            return [...updated, {
                moduleName: targetName,
                level,
                savedNodes: [],
                savedEdges: [],
                subsystemNodeId,
                parentBatchResult: batchResult,
                parentSignalMap,
            }];
        });

        setNodes(targetNodes as any);
        setEdges(targetEdges);
        setModuleName(targetName);
    };

    // Commit current inner canvas into the parent breadcrumb's savedNodes.
    // Called on every nodes/edges change while drilled in so auto-save always sees fresh root.
    const commitCurrentLevel = (innerNodes: any[], innerEdges: Edge[]) => {
        setBreadCrumbs(prev => _commitToParent(prev, innerNodes, innerEdges));
    };

    // Navigates back to a breadcrumb level, restoring its saved graph.
    // Commits the current inner state first so edits are not lost.
    const removeBreadCrumb = (level: number) => {
        setBreadCrumbs(prev => {
            const committed = _commitToParent(prev, nodesRef.current, edgesRef.current);
            const crumb = committed[level];
            if (crumb) {
                setNodes(crumb.savedNodes as any);
                setEdges(crumb.savedEdges);
                setModuleName(crumb.moduleName);
            }
            return committed.filter(state => state.level <= level);
        });
    };

    function renameCurrent(name: string) {
        if (name === moduleName) return;
        setModuleName(name);
        setBreadCrumbs(prev => {
            const last = prev.length - 1;
            const current = prev[last];
            const next = [...prev];
            next[last] = {...current, moduleName: name};
            if (!last) return next;

            // The parent owns the instance name. Keep node and port IDs stable.
            const parent = prev[last - 1];
            next[last - 1] = {...parent, savedNodes: parent.savedNodes.map(node =>
                node.id === current.subsystemNodeId
                    ? {...node, data: Object.assign(Object.create(Object.getPrototypeOf(node.data)), node.data, {name})}
                    : node)};
            return _commitToParent(next, nodesRef.current, edgesRef.current);
        });
    }

    /** The graph around a subsystem holds its parameters. The caller owns those of the design itself. */
    const setInstanceParameters = (params: TParam[]) => setBreadCrumbs(prev => {
        const last = prev.length - 1, id = prev[last].subsystemNodeId, next = [...prev];
        if (!last) return prev;
        next[last - 1] = {...prev[last - 1], savedNodes: prev[last - 1].savedNodes.map(node => node.id !== id ? node
            : {...node, data: Object.assign(Object.create(Object.getPrototypeOf(node.data)), node.data, {params})})};
        return _commitToParent(next, nodesRef.current, edgesRef.current);
    });

    return {
        renameCurrent,
        setInstanceParameters,
        resetHierarchy: (name: string) => setBreadCrumbs([{moduleName: name, level: 0, savedNodes: [], savedEdges: []}]),
        breadCrumbs,
        drillInto,
        removeBreadCrumb,
        commitCurrentLevel,
    };
};
