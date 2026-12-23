import React from "react";
import {uniqueBlockName} from '../../lib/BlockNames.ts';
import {Edge, Panel, useReactFlow, useStore} from "reactflow";
import {Module} from "../../containers/Module.ts";
import {TReactFlowNode} from "../../types/TReactFlowNode.ts";

type Props = {
    beforeInsert: () => void
    setNodes: React.Dispatch<React.SetStateAction<any[]>>
    setEdges: React.Dispatch<React.SetStateAction<Edge[]>>
}

const SubsystemPanel = ({setNodes, setEdges, beforeInsert}: Props) => {
    const {getEdges, getNodes} = useReactFlow();

    // useStore(s => s.nodeInternals) is the reliable way to get selected state in RF11
    const selectedCount = useStore(s => {
        const nodes = Array.from((s.nodeInternals as any)?.values() ?? []);
        return (nodes as any[]).filter((n: any) =>
            n.selected && n.data?.id !== "inPort" && n.data?.id !== "outPort"
        ).length;
    });

    if (selectedCount < 2) return null;

    // Get the full node list at click time (not reactive — just for the handler)
    const getEligible = () => getNodes().filter(n =>
        n.selected && n.data?.id !== "inPort" && n.data?.id !== "outPort"
    );

    const handleCreate = () => {
        const allEdges = getEdges();
        const allNodes = getNodes();
        const eligible = getEligible();
        const ts = Date.now();

        const selectedIds = new Set(eligible.map(n => n.id));

        const incomingEdges = allEdges.filter(e => !selectedIds.has(e.source) && selectedIds.has(e.target));
        const outgoingEdges = allEdges.filter(e => selectedIds.has(e.source) && !selectedIds.has(e.target));
        const internalEdges = allEdges.filter(e => selectedIds.has(e.source) && selectedIds.has(e.target));

        // Helper to get source port info from a node
        const getSrcPort = (nodeId: string, portId: string) => {
            const node = allNodes.find(n => n.id === nodeId);
            return node?.data?.outputPorts?.find((p: any) => p.id === portId)
                ?? {widthValue: 16, signed: true, parallelization: 1, minWidth: 1, maxWidth: 512};
        };

        // Create inPort boundary nodes (one per unique incoming source port)
        const seenIncoming = new Map<string, number>(); // "srcId:srcHandle" -> port index
        const inPortNodes: any[] = [];
        const inBoundaryEdges: Edge[] = [];
        const inPortIndexMap = new Map<string, number>(); // edge.id -> port index

        incomingEdges.forEach((edge) => {
            const key = `${edge.source}:${edge.sourceHandle}`;
            let idx: number;
            if (seenIncoming.has(key)) {
                idx = seenIncoming.get(key)!;
            } else {
                idx = seenIncoming.size;
                seenIncoming.set(key, idx);
                const srcPort = getSrcPort(edge.source, edge.sourceHandle ?? "");
                inPortNodes.push({
                    id: `sub_inp_${idx}_${ts}`,
                    type: "inputNode",
                    position: {x: -200, y: idx * 80},
                    data: {
                        id: "inPort",
                        name: `in${idx}`,
                        type: "inputNode",
                        description: "",
                        icon: `in${idx}`,
                        combinatorial: true,
                        inputPorts: [],
                        outputPorts: [{
                            id: `in_${idx}`,
                            name: `in${idx}`,
                            description: "",
                            widthValue: srcPort.widthValue,
                            signed: srcPort.signed,
                            dataType: srcPort.dataType ?? "int",
                            fractionBits: srcPort.fractionBits ?? 0,
                            parallelization: srcPort.parallelization ?? 1,
                            minWidth: srcPort.minWidth ?? 1,
                            maxWidth: srcPort.maxWidth ?? 512,
                        }],
                        params: [],
                    }
                });
            }
            inPortIndexMap.set(edge.id, idx);
            inBoundaryEdges.push({
                id: `sub_ie_${edge.id}_${ts}`,
                source: `sub_inp_${idx}_${ts}`,
                sourceHandle: `in_${idx}`,
                target: edge.target,
                targetHandle: edge.targetHandle,
                type: "default",
            });
        });

        // Create outPort boundary nodes
        const outPortNodes: any[] = [];
        const outBoundaryEdges: Edge[] = [];

        outgoingEdges.forEach((edge, i) => {
            const srcPort = getSrcPort(edge.source, edge.sourceHandle ?? "");
            outPortNodes.push({
                id: `sub_out_${i}_${ts}`,
                type: "outputNode",
                position: {x: 400, y: i * 80},
                data: {
                    id: "outPort",
                    name: `out${i}`,
                    type: "outputNode",
                    description: "",
                    icon: `out${i}`,
                    combinatorial: true,
                    inputPorts: [{
                        id: `out_${i}`,
                        name: `out${i}`,
                        description: "",
                        widthValue: srcPort.widthValue,
                        signed: srcPort.signed,
                        dataType: srcPort.dataType ?? "int",
                        fractionBits: srcPort.fractionBits ?? 0,
                        parallelization: srcPort.parallelization ?? 1,
                        minWidth: srcPort.minWidth ?? 1,
                        maxWidth: srcPort.maxWidth ?? 512,
                    }],
                    outputPorts: [],
                    params: [],
                }
            });
            outBoundaryEdges.push({
                id: `sub_oe_${i}_${ts}`,
                source: edge.source,
                sourceHandle: edge.sourceHandle,
                target: `sub_out_${i}_${ts}`,
                targetHandle: `out_${i}`,
                type: "default",
            });
        });

        // Build module config
        const moduleConfig = {
            id: `subsystem_${ts}`,
            name: uniqueBlockName("Subsystem", allNodes),
            description: "Auto-generated subsystem",
            icon: "\\Sigma",
            combinatorial: false,
            parallelization: 1,
            hdl: "",
            params: [],
            graph: {
                nodes: [...eligible, ...inPortNodes, ...outPortNodes],
                edges: [...internalEdges, ...inBoundaryEdges, ...outBoundaryEdges],
            },
        };

        const module = new Module(moduleConfig as any);

        // Centroid of selected nodes
        const cx = eligible.reduce((s, n) => s + n.position.x, 0) / eligible.length;
        const cy = eligible.reduce((s, n) => s + n.position.y, 0) / eligible.length;

        const moduleNode = {
            id: `sub_${ts}`,
            type: "defaultNode",
            position: {x: cx, y: cy},
            data: module,
        };

        // Re-route external edges to/from module node
        const seenReroutedIn = new Map<string, string>(); // "srcId:srcHandle" -> targetHandle on module
        const newIncoming: Edge[] = incomingEdges.map((edge) => {
            const idx = inPortIndexMap.get(edge.id)!;
            const handle = `in_${idx}`;
            seenReroutedIn.set(`${edge.source}:${edge.sourceHandle}`, handle);
            return {
                ...edge,
                id: `${edge.id}_r${ts}`,
                target: `sub_${ts}`,
                targetHandle: handle,
            };
        });
        // Deduplicate — if same source drives multiple internal inputs, only one external edge needed
        const uniqueIncoming = newIncoming.filter((e, i, arr) =>
            arr.findIndex(x => x.source === e.source && x.sourceHandle === e.sourceHandle && x.targetHandle === e.targetHandle) === i
        );

        const newOutgoing: Edge[] = outgoingEdges.map((edge, i) => ({
            ...edge,
            id: `${edge.id}_r${ts}`,
            source: `sub_${ts}`,
            sourceHandle: `out_${i}`,
        }));

        // Update graph
        const removedEdgeIds = new Set([
            ...incomingEdges.map(e => e.id),
            ...outgoingEdges.map(e => e.id),
            ...internalEdges.map(e => e.id),
        ]);

        beforeInsert();
        setNodes((prev: any[]) => [
            ...prev.filter(n => !selectedIds.has(n.id)),
            moduleNode,
        ]);
        setEdges((prev: Edge[]) => [
            ...prev.filter(e => !removedEdgeIds.has(e.id)),
            ...uniqueIncoming,
            ...newOutgoing,
        ]);
    };

    return (
        <Panel position="bottom-center" className="mb-2">
            <button
                onClick={handleCreate}
                title="Wrap selected blocks into a reusable subsystem module"
                className="text-xs font-medium px-3 py-1.5 bg-indigo-500 text-white rounded shadow hover:bg-indigo-600 transition-colors border border-indigo-600"
            >
                Create Subsystem ({selectedCount} blocks)
            </button>
        </Panel>
    );
};

export default SubsystemPanel;
