import type {TModuleConfig, TModuleGraph} from "../types/TModuleConfig.ts";
import type {TBreadCrumb} from "../types/TBreadCrumb.ts";
import {withCanonicalSignalsFromLegacy} from "./SignalMigration.ts";
import {Block} from "../containers/Block.ts";

/** A content-pinned static library snapshot, never executable project code. */
export type LibraryLink = {
    formatVersion: 1;
    libraryId: string;
    revision: string;
    state: "linked" | "detached";
    generator?: {id: string; version: string; parameters: Record<string, unknown>};
};

const canonical = (value: unknown): unknown => Array.isArray(value)
    ? value.map(canonical)
    : value !== null && typeof value === "object"
        ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
            .map(([key, item]) => [key, canonical(item)]))
        : value;

export async function pinLibrarySnapshot(config: TModuleConfig): Promise<TModuleConfig> {
    const snapshot = structuredClone(config);
    snapshot.graph = withCanonicalSignalsFromLegacy(snapshot.graph);
    if (snapshot.libraryLink?.generator) {
        validateLibraryMetadata({nodes: [{id: "import", data: snapshot} as unknown as TModuleGraph["nodes"][number]], edges: []});
        return snapshot; // Preserve generated provenance and detached state; never silently regenerate.
    }
    const bytes = new TextEncoder().encode(JSON.stringify(canonical({graph: snapshot.graph, params: snapshot.params ?? []})));
    const digest = await crypto.subtle.digest("SHA-256", bytes);
    const revision = `sha256:${Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("")}`;
    return {...snapshot, libraryLink: {formatVersion: 1, libraryId: config.id, revision, state: "linked"}};
}

/** Detach only this instance: preserve all graph identities, wiring and provenance. */
export function detachLibraryInstance(graph: TModuleGraph, nodeId: string): TModuleGraph {
    const node = graph.nodes.find(item => item.id === nodeId);
    if (!node?.data.graph || node.data.libraryLink?.state !== "linked") return graph;
    return {...graph, nodes: graph.nodes.map(item => item !== node ? item : {
        ...item, data: new Block({...item.data, libraryLink: {...item.data.libraryLink!, state: "detached"}}),
    })};
}

/** A linked ancestor owns its entire expansion, including nested custom subsystems. */
export function inspectedLibrary(crumbs: TBreadCrumb[]): LibraryLink | undefined {
    for (let depth = 1; depth < crumbs.length; depth++) {
        const link = crumbs[depth - 1].savedNodes.find(node => node.id === crumbs[depth].subsystemNodeId)?.data.libraryLink;
        if (link?.state === "linked") return link;
    }
}

export function validateLibraryMetadata(graph: TModuleGraph): void {
    for (const node of graph.nodes) {
        const link = node.data.libraryLink;
        if (link !== undefined && (!link || link.formatVersion !== 1 ||
            typeof link.libraryId !== "string" || !link.libraryId ||
            typeof link.revision !== "string" || !/^sha256:[0-9a-f]{64}$/.test(link.revision) ||
            !["linked", "detached"].includes(link.state) ||
            Object.keys(link).some(key => !["formatVersion", "libraryId", "revision", "state", "generator"].includes(key)) ||
            (link.generator !== undefined && !validGeneratorReference(link.generator)) ||
            !node.data.graph || !Array.isArray(node.data.graph.nodes) || !Array.isArray(node.data.graph.edges))) {
            throw new Error(`Invalid or unsupported library snapshot metadata on node ${node.id}`);
        }
        if (node.data.graph) validateLibraryMetadata(node.data.graph);
    }
}

function validGeneratorReference(value: unknown): boolean {
    if (!value || typeof value !== "object" || Array.isArray(value)) return false;
    const ref = value as Record<string, unknown>;
    return Object.keys(ref).sort().join() === "id,parameters,version" &&
        typeof ref.id === "string" && ref.id.length > 0 &&
        typeof ref.version === "string" && ref.version.length > 0 &&
        !!ref.parameters && typeof ref.parameters === "object" && !Array.isArray(ref.parameters);
}
