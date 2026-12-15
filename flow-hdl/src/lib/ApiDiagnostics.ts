export type ApiDiagnostic = {
    code?: unknown;
    severity?: unknown;
    message?: unknown;
    edge_id?: unknown;
    node_id?: unknown;
    port_id?: unknown;
    node_path?: unknown;
};

export type CompilerDiagnostic = {
    code: string;
    severity: "error" | "warning";
    message: string;
    edgeId?: string;
    nodeId?: string;
    portId?: string;
    nodePath?: string[];
};

export function apiDiagnostics(result: unknown): CompilerDiagnostic[] {
    if (typeof result !== "object" || result === null) return [];
    const value = result as Record<string, unknown>;
    if (!Array.isArray(value.diagnostics)) return [];
    return (value.diagnostics as ApiDiagnostic[]).flatMap(item => {
        if (typeof item.message !== "string") return [];
        return [{
            code: typeof item.code === "string" ? item.code : "E_GRAPH",
            severity: item.severity === "warning" ? "warning" as const : "error" as const,
            message: item.message,
            ...(typeof item.edge_id === "string" ? {edgeId: item.edge_id} : {}),
            ...(typeof item.node_id === "string" ? {nodeId: item.node_id} : {}),
            ...(typeof item.port_id === "string" ? {portId: item.port_id} : {}),
            ...(Array.isArray(item.node_path) && item.node_path.every(value => typeof value === "string")
                ? {nodePath: item.node_path as string[]} : {}),
        }];
    });
}

/** Turn structured compiler diagnostics into a short graph-local UI message. */
export function formatApiError(result: unknown, status: number): string {
    if (typeof result !== "object" || result === null) return `Server error ${status}`;
    const value = result as Record<string, unknown>;
    const diagnostics = Array.isArray(value.diagnostics) ? value.diagnostics as ApiDiagnostic[] : [];
    if (diagnostics.length > 0) {
        return diagnostics.slice(0, 3).map(item => {
            const location = [
                typeof item.edge_id === "string" ? `wire ${item.edge_id}` : "",
                typeof item.node_id === "string" ? item.node_id : "",
                typeof item.port_id === "string" ? item.port_id : "",
            ].filter(Boolean).join(" → ");
            const message = typeof item.message === "string" ? item.message : "Invalid graph";
            return location ? `${location}: ${message}` : message;
        }).join(" | ");
    }
    return typeof value.error === "string" ? value.error : `Server error ${status}`;
}
