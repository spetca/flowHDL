import type {CompilerDiagnostic} from "./ApiDiagnostics.ts";

export type VisibleDiagnostic = CompilerDiagnostic & {
    focusNodeId?: string;
    focusEdgeId?: string;
    descendant: boolean;
};

const startsWithPath = (path: string[], prefix: string[]) =>
    prefix.every((segment, index) => path[index] === segment);

/** Project root-relative compiler locations onto the graph currently on screen. */
export function diagnosticsAtLevel(
    diagnostics: CompilerDiagnostic[],
    hierarchyPath: string[],
    localNodeIds: Set<string>,
): VisibleDiagnostic[] {
    const visible: VisibleDiagnostic[] = [];
    for (const diagnostic of diagnostics) {
        const path = diagnostic.nodePath;
        if (!path) {
            // Legacy diagnostics without a hierarchy path are root-scoped.
            // Repeated local node IDs must not leak errors into another graph.
            if (hierarchyPath.length > 0) continue;
            if (diagnostic.nodeId && localNodeIds.has(diagnostic.nodeId)) {
                visible.push({...diagnostic, focusNodeId: diagnostic.nodeId,
                    focusEdgeId: diagnostic.edgeId, descendant: false});
            }
            continue;
        }
        const graphPath = path.slice(0, -1);
        if (!startsWithPath(graphPath, hierarchyPath) || hierarchyPath.length > graphPath.length) continue;
        if (hierarchyPath.length < graphPath.length) {
            const subsystemId = path[hierarchyPath.length];
            if (localNodeIds.has(subsystemId)) {
                visible.push({...diagnostic, focusNodeId: subsystemId, descendant: true});
            }
            continue;
        }
        const nodeId = diagnostic.nodeId ?? path[path.length - 1];
        if (localNodeIds.has(nodeId)) {
            visible.push({...diagnostic, focusNodeId: nodeId,
                focusEdgeId: diagnostic.edgeId, descendant: false});
        }
    }
    return visible;
}
