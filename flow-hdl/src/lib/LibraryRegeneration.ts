import type {TModuleConfig, TModuleGraph} from "../types/TModuleConfig.ts";
import {Block} from "../containers/Block.ts";
import {reconcileSubsystem} from "./HierarchyEditing.ts";
import {validateLibraryMetadata} from "./LibrarySubsystem.ts";

export const isCounterGenerator = (id: string) => id === 'flow.stop_counter' || id === 'flow.rollover_counter';

export type LibraryReplacement = {
    nodeId: string;
    baseline: string;
    graph: TModuleGraph;
    oldParameters: Record<string, unknown>;
    newParameters: Record<string, unknown>;
};

/** Build an immutable candidate for compiler validation, never edit the live graph. */
export function prepareLibraryReplacement(parent: TModuleGraph, nodeId: string, generated: TModuleConfig): LibraryReplacement {
    const node = parent.nodes.find(item => item.id === nodeId);
    const oldLink = node?.data.libraryLink;
    const newLink = generated.libraryLink;
    if (!node || oldLink?.state !== "linked" || !oldLink.generator ||
        newLink?.state !== "linked" || !newLink.generator ||
        oldLink.libraryId !== newLink.libraryId || oldLink.generator.id !== newLink.generator.id ||
        oldLink.generator.version !== newLink.generator.version) {
        throw new Error("Regeneration requires the same linked generator and pinned version");
    }
    // Temporarily remove ownership only in the candidate to reuse boundary reconciliation.
    const candidate = reconcileSubsystem({...parent, nodes: parent.nodes.map(item => item !== node ? item : {
        ...item, data: new Block({...item.data, libraryLink: {...oldLink, state: "detached"}}),
    })}, nodeId, generated.graph);
    const updated = candidate.nodes.find(item => item.id === nodeId)!;
    // Counter width changes only the count output. Keep its boundary identity
    // and every wire. The compiler checks the new width against the parent.
    const counter = isCounterGenerator(newLink.generator.id);
    const outputs = node.data.outputPorts.map(port => {
        if (!counter || port.boundaryRef?.nodeId !== 'count') return port;
        const next = updated.data.outputPorts.find(p=>p.id===port.id && p.boundaryRef?.nodeId==='count');
        return next ?? port;
    });
    const interfaceKey = (data: Block, out = data.outputPorts) => JSON.stringify([data.inputPorts, out].map(ports =>
        ports.map(port => ({id: port.id, boundaryRef: port.boundaryRef, signal: port.signal}))));
    if (interfaceKey(node.data, outputs) !== interfaceKey(updated.data)) {
        throw new Error("This regeneration changes the interface; explicit rewiring confirmation is not implemented yet");
    }
    const graph = {...candidate, nodes: candidate.nodes.map(item => item !== updated ? item : {
        ...item, data: new Block({...item.data, inputPorts: node.data.inputPorts, outputPorts: outputs,
            libraryLink: structuredClone(newLink)}),
    })};
    validateLibraryMetadata(graph);
    return {nodeId, baseline: JSON.stringify(parent), graph,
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
