import type {IPort} from "../interfaces/IPort.ts";
import type {TModuleGraph} from "../types/TModuleConfig.ts";
import type {TBreadCrumb} from "../types/TBreadCrumb.ts";
import {subsystemIdentifier} from "./HierarchyIdentity.ts";
import {withCanonicalSignalsFromLegacy} from "./SignalMigration.ts";
import {Block} from "../containers/Block.ts";
import {propagateTypes} from "./TypePropagation.ts";

const refKey = (ref: NonNullable<IPort["boundaryRef"]>) => JSON.stringify([ref.nodeId, ref.portId]);
const ordered = <T extends {id: string}>(items: T[], ids: string[]): T[] => {
    const positions = new Map(ids.map((id, index) => [id, index]));
    return [...items].sort((left, right) =>
        (positions.get(left.id) ?? Number.MAX_SAFE_INTEGER) -
        (positions.get(right.id) ?? Number.MAX_SAFE_INTEGER));
};

/** Preserve external handle identity while mirroring the live child interface. */
function reconcilePorts(existing: IPort[], graph: TModuleGraph, input: boolean): IPort[] {
    const boundaries = graph.nodes
        .filter(node => node.data.id === (input ? "inPort" : "outPort"))
        .flatMap(node => (input ? node.data.outputPorts : node.data.inputPorts).map(port => ({
            ...port, name: node.data.name, boundaryRef: {nodeId: node.id, portId: port.id},
        })));
    const byRef = new Map(boundaries.map(port => [refKey(port.boundaryRef), port]));
    const reservedIds = new Set(existing.map(port => port.id));
    const result: IPort[] = [];
    for (const old of existing) {
        if (!old.boundaryRef) continue;
        const key = refKey(old.boundaryRef);
        const current = byRef.get(key);
        if (!current) continue; // Boundary removed; never bind its handle to another port.
        result.push({...current, id: old.id});
        byRef.delete(key);
    }
    for (const current of byRef.values()) {
        const base = `${subsystemIdentifier(current.boundaryRef.nodeId)}__${subsystemIdentifier(current.boundaryRef.portId)}`;
        let id = base;
        for (let suffix = 2; reservedIds.has(id); suffix++) id = `${base}_${suffix}`;
        reservedIds.add(id);
        result.push({...current, id});
    }
    return result;
}

/** Commit a child graph and prune only connections to removed boundary handles. */
export function reconcileSubsystem(parent: TModuleGraph, subsystemId: string, child: TModuleGraph): TModuleGraph {
    // Inspection may change selection/dimensions, but cannot rewrite a pinned snapshot.
    if (parent.nodes.find(node => node.id === subsystemId)?.data.libraryLink?.state === "linked") return parent;
    // Legacy correspondence must be captured from the OLD graph before editing.
    const normalized = withCanonicalSignalsFromLegacy(parent);
    const inner = withCanonicalSignalsFromLegacy(child);
    const nodes = normalized.nodes.map(node => node.id !== subsystemId ? node : {
        ...node,
        data: Object.assign(new Block({...node.data,
            inputPorts: reconcilePorts(node.data.inputPorts, inner, true),
            outputPorts: reconcilePorts(node.data.outputPorts, inner, false)}), {graph: inner}),
    });
    const before = normalized.nodes.find(node => node.id === subsystemId);
    const after = nodes.find(node => node.id === subsystemId);
    if (!before || !after) return parent;
    const removedInputs = new Set(before.data.inputPorts.map(port => port.id)
        .filter(id => !after.data.inputPorts.some(port => port.id === id)));
    const removedOutputs = new Set(before.data.outputPorts.map(port => port.id)
        .filter(id => !after.data.outputPorts.some(port => port.id === id)));
    const edges = parent.edges.filter(edge =>
        !(edge.target === subsystemId && removedInputs.has(edge.targetHandle ?? "")) &&
        !(edge.source === subsystemId && removedOutputs.has(edge.sourceHandle ?? "")));
    return {nodes, edges};
}

// React Flow changes selection and measured bounds while navigating. Rebuilding
// the subsystem for those changes can rewrite port names and compiler metadata.
function unchangedCanvas(previous: TModuleGraph, next: TModuleGraph) {
    if (previous.nodes === next.nodes && previous.edges === next.edges) return true;
    if (previous.nodes.length !== next.nodes.length || previous.edges.length !== next.edges.length) return false;
    const snapshot = (graph: TModuleGraph) => JSON.stringify([
        graph.nodes.map(({selected, dragging, positionAbsolute, width, height, ...node}) => node),
        graph.edges.map(({selected, ...edge}) => edge),
    ]);
    return snapshot(previous) === snapshot(next);
}

const outputTypes = (data: Block): string => JSON.stringify(data.outputPorts.map(port =>
    [port.id, port.widthValue, port.signed, port.dataType, port.fractionBits, port.parallelization]));

/** Pure leaf-to-root breadcrumb commit, shared by navigation and autosave. */
export function commitHierarchy(crumbs: TBreadCrumb[], child: TModuleGraph): TBreadCrumb[] {
    if (crumbs.length < 2) return crumbs;
    const updated = [...crumbs];
    let graph = child;
    for (let depth = crumbs.length - 1; depth >= 1; depth--) {
        const childCrumb = updated[depth];
        const id = childCrumb.subsystemNodeId;
        if (!id) break;
        const parent = updated[depth - 1];
        // A read-only visit must preserve the pinned snapshot, including compiler
        // metadata that a reconstructed Block does not store.
        const subsystem = parent.savedNodes.find(node => node.id === id)?.data;
        if (subsystem?.libraryLink?.state === "linked" ||
            (subsystem?.graph && unchangedCanvas(subsystem.graph, graph))) {
            graph = {nodes: parent.savedNodes, edges: parent.savedEdges};
            continue;
        }
        const detached = childCrumb.detachedParent ?? {
            inputPorts: [], outputPorts: [], edges: [], inputOrder: [], outputOrder: [], edgeOrder: [],
        };
        const candidateNodes = parent.savedNodes.map(node => node.id !== id ? node : ({
            ...node,
            data: new Block({...node.data,
                inputPorts: ordered([...node.data.inputPorts, ...detached.inputPorts.filter(
                    port => !node.data.inputPorts.some(current => current.id === port.id))], detached.inputOrder),
                outputPorts: ordered([...node.data.outputPorts, ...detached.outputPorts.filter(
                    port => !node.data.outputPorts.some(current => current.id === port.id))], detached.outputOrder),
            }),
        }));
        const candidateEdges = ordered([...parent.savedEdges, ...detached.edges.filter(
            edge => !parent.savedEdges.some(current => current.id === edge.id))], detached.edgeOrder);
        const candidate = {nodes: candidateNodes, edges: candidateEdges};
        graph = reconcileSubsystem(candidate, id, graph);
        const candidateNode = candidate.nodes.find(node => node.id === id);
        const currentNode = graph.nodes.find(node => node.id === id);
        if (candidateNode && currentNode) {
            if (outputTypes(candidateNode.data) !== outputTypes(currentNode.data))
                graph = {...graph, nodes: propagateTypes(graph, [id])};
            const inputPorts = candidateNode.data.inputPorts.filter(port =>
                !currentNode.data.inputPorts.some(current => current.id === port.id));
            const outputPorts = candidateNode.data.outputPorts.filter(port =>
                !currentNode.data.outputPorts.some(current => current.id === port.id));
            const edges = candidate.edges.filter(edge => !graph.edges.some(current => current.id === edge.id));
            const {detachedParent: _oldDetached, ...cleanCrumb} = childCrumb;
            updated[depth] = inputPorts.length || outputPorts.length || edges.length
                ? {...cleanCrumb, detachedParent: {
                    inputPorts, outputPorts, edges,
                    inputOrder: candidateNode.data.inputPorts.map(port => port.id),
                    outputOrder: candidateNode.data.outputPorts.map(port => port.id),
                    edgeOrder: candidate.edges.map(edge => edge.id),
                }}
                : cleanCrumb;
        }
        updated[depth - 1] = {...parent, savedNodes: graph.nodes, savedEdges: graph.edges};
    }
    return updated;
}
