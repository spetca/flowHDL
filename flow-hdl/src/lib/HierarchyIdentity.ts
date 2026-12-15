/** Must match graph_utils.subsystem_identifier: display names are not identity. */
export function subsystemIdentifier(nodeId: string): string {
    return "n_" + Array.from(new TextEncoder().encode(nodeId),
        byte => byte.toString(16).padStart(2, "0")).join("");
}

export function subsystemPrefix(nodeIds: string[]): string {
    return nodeIds.map(id => subsystemIdentifier(id) + ".").join("");
}
