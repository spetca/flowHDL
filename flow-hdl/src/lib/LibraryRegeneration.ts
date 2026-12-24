import {portFormat, sameSignal, withFormat} from "./SignalType.ts";
import type {TModuleConfig, TModuleGraph} from "../types/TModuleConfig.ts";
import {Block} from "../containers/Block.ts";
import {reconcileSubsystem} from "./HierarchyEditing.ts";
import {validateLibraryMetadata} from "./LibrarySubsystem.ts";

export type GeneratorPolicy = {id:string; version:string; resizable:string[]};
type Resize = {name:string; from:number; to:number; connections:number};

export type LibraryReplacement = {
    nodeId: string;
    allowUnwired: boolean;
    resized: Resize[];
    baseline: string;
    graph: TModuleGraph;
    oldParameters: Record<string, unknown>;
    newParameters: Record<string, unknown>;
};

/** Build an immutable candidate for compiler validation, never edit the live graph. */
export function prepareLibraryReplacement(parent: TModuleGraph, nodeId: string, generated: TModuleConfig, policy:GeneratorPolicy): LibraryReplacement {
    const node = parent.nodes.find(item => item.id === nodeId);
    const oldLink = node?.data.libraryLink;
    const newLink = generated.libraryLink;
    if (!node || oldLink?.state !== "linked" || !oldLink.generator ||
        newLink?.state !== "linked" || !newLink.generator ||
        oldLink.libraryId !== newLink.libraryId || oldLink.generator.id !== newLink.generator.id ||
        oldLink.generator.version !== newLink.generator.version ||
        policy.id !== newLink.generator.id || policy.version !== newLink.generator.version) {
        throw new Error("Regeneration requires the same linked generator and pinned version");
    }
    // Temporarily remove ownership only in the candidate to reuse boundary reconciliation.
    const candidate = reconcileSubsystem({...parent, nodes: parent.nodes.map(item => item !== node ? item : {
        ...item, data: new Block({...item.data, libraryLink: {...oldLink, state: "detached"}}),
    })}, nodeId, generated.graph);
    const updated = candidate.nodes.find(item => item.id === nodeId)!;
    // Reconciliation preserves the outer handles by matching boundary references.
    // A declared resize may only change width. It may never remove a connection.
    const resized:Resize[]=[];
    const incompatible = () => new Error("The new interface would require rewiring. The current graph is unchanged.");
    for (const key of ['inputPorts','outputPorts'] as const) {
        const previous=node.data[key], next=updated.data[key];
        if (previous.length!==next.length || candidate.edges.length!==parent.edges.length) throw incompatible();
        for (const port of previous) {
            const other=next.find(p=>p.id===port.id);
            const ref=port.boundaryRef;
            if (!other || !ref || ref.nodeId!==other.boundaryRef?.nodeId || ref.portId!==other.boundaryRef.portId ||
                !sameSignal(withFormat(port,{widthValue:1}).signal,withFormat(other,{widthValue:1}).signal)) throw incompatible();
            const from=portFormat(port).widthValue, to=portFormat(other).widthValue;
            if (from===to) continue;
            if (!policy.resizable.includes(ref.nodeId)) throw incompatible();
            const connections=parent.edges.filter(edge=>key==='inputPorts'
                ? edge.target===nodeId && edge.targetHandle===port.id
                : edge.source===nodeId && edge.sourceHandle===port.id).length;
            resized.push({name:port.name, from, to, connections});
        }
    }
    const graph = {...candidate, nodes: candidate.nodes.map(item => item !== updated ? item : {
        ...item, data: new Block({...item.data,
            libraryLink: structuredClone(newLink)}),
    })};
    validateLibraryMetadata(graph);
    return {nodeId, allowUnwired:policy.resizable.length>0, resized, baseline: JSON.stringify(parent), graph,
        oldParameters: structuredClone(oldLink.generator.parameters),
        newParameters: structuredClone(newLink.generator.parameters)};
}

/** Validate the complete candidate, then reject any intervening edits before commit. */
export async function validateLibraryReplacement(
    replacement: LibraryReplacement,
    validate: (graph: TModuleGraph) => Promise<void>,
    currentGraph: () => TModuleGraph,
): Promise<TModuleGraph> {
    await validate(replacement.graph);
    if (JSON.stringify(currentGraph()) !== replacement.baseline) {
        throw new Error("Graph changed during regeneration; preview again before applying");
    }
    // The caller must push its undo snapshot and commit this graph synchronously.
    return replacement.graph;
}
