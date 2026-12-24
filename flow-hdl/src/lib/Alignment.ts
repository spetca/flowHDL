import type {TReactFlowNode} from "../types/TReactFlowNode.ts";

export type AlignmentState = "aligned" | "offset" | "intentional" | "unknown";
type Offset = {port_id: string; reference_port_id: string; amount: number; unit: "clocks" | "samples"; enable?: string; origins: string[]};
export type AlignedBlock = {
    nodeId: string;
    nodePath: string[];
    state: AlignmentState;
    message: string;
    offsets: Offset[];
    signature: string;
    inLibrary: boolean;
};
export type NodeAlignment = {state: AlignmentState; label: string; message: string};

/** The compiler's findings, as POST /api/alignment/ returns them. */
export const alignedBlocks = (result: {blocks: Array<Omit<AlignedBlock, "nodeId" | "nodePath" | "inLibrary">
    & {node_id: string; node_path: string[]; in_library: boolean}>}): AlignedBlock[] =>
    result.blocks.map(({node_id, node_path, in_library, ...item}) => ({...item, nodeId: node_id, nodePath: node_path, inLibrary: in_library}));

/** Offsets that the designer accepted, at every level. They go with the request because the hardware omits them. */
export function acceptedOffsets(nodes: TReactFlowNode[], path: string[] = []): {node_path: string[]; signature: string}[] {
    return nodes.flatMap(({id, data}) => [
        ...(data.intentionalOffset ? [{node_path: [...path, id], signature: data.intentionalOffset}] : []),
        ...(data.graph ? acceptedOffsets(data.graph.nodes, [...path, id]) : []),
    ]);
}

export const offsetLabel = ({amount, unit}: Offset): string => `+${amount} ${unit === "clocks" ? "clk" : "smp"}`;

const MARKS = {aligned: "=", offset: "≠", intentional: "✓", unknown: "?"};

/** Findings for the graph on screen. A subsystem shows how many offsets are left to judge inside it. */
export function alignmentAtLevel(all: AlignedBlock[], level: string[]) {
    const nodes = new Map<string, NodeAlignment>(), wires = new Map<string, string>(), inside = new Map<string, number>();
    const blocks: AlignedBlock[] = [], largest = new Map<string, Offset>();
    for (const item of all) {
        if (!level.every((id, index) => item.nodePath[index] === id)) continue;
        const child = item.nodePath[level.length];
        if (item.nodePath.length > level.length + 1) {
            if (item.state === "offset" && !item.inLibrary) inside.set(child, (inside.get(child) ?? 0) + 1);
            continue;
        }
        blocks.push(item);
        nodes.set(child, {state: item.state, label: MARKS[item.state], message: item.message});
        if (item.state === "offset") for (const offset of item.offsets) {
            const wire = JSON.stringify([child, offset.port_id]), label = offsetLabel(offset);
            const shown = largest.get(wire);
            if (shown && shown.amount > offset.amount) continue;
            largest.set(wire, offset);
            wires.set(wire, label);
        }
    }
    for (const [id, count] of inside) nodes.set(id, {state: "offset", label: String(count),
        message: `${count} block${count === 1 ? "" : "s"} inside combine signals of different age. Open the subsystem to see them.`});
    return {nodes, wires, blocks};
}
