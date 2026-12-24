import {readVectorSets} from "./VectorSets.ts";
import type {Edge} from "reactflow";
import type {TReactFlowNode} from "../types/TReactFlowNode.ts";
import type {TParam} from "../types/TBlockProps.ts";
import type {TFlowProject, TModuleConfig, TModuleGraph} from "../types/TModuleConfig.ts";
import {getFlowGraphJson} from "./ModuleGeneration.ts";
import {
    FLOW_IR_FORMAT_VERSION,
    FLOW_PROJECT_FORMAT_VERSION,
} from "../constants/FlowVersions.ts";
import {CLOCKING} from "../constants/Clocking.ts";
import {upgradedGraph} from "./SignalMigration.ts";
import {validateLibraryMetadata} from "./LibrarySubsystem.ts";

export {FLOW_IR_FORMAT_VERSION, FLOW_PROJECT_FORMAT_VERSION};

type ProjectTest = NonNullable<TFlowProject["tests"]>[number];

type CreateProjectOptions = {
    params?: TParam[];
    tests?: ProjectTest[];
    vectorInputs?: Record<string, string>;
    vectorSets?: import("./VectorSets.ts").VectorSet[];
    signalUnits?: boolean;
    selectedProbeIds?: string[];
};

export const createFlowProject = (
    moduleName: string,
    nodes: TReactFlowNode[],
    edges: Edge[],
    options: CreateProjectOptions = {},
): TFlowProject => {
    const ir = getFlowGraphJson(moduleName, nodes, edges, options.params);
    const {format: _format, formatVersion: _formatVersion, ...design} = ir;

    return {
        ...design,
        format: "flow-project",
        formatVersion: FLOW_PROJECT_FORMAT_VERSION,
        tests: options.tests ?? [],
        simState: {
            ...(options.vectorSets?.length ? {vectorSets:options.vectorSets} : {}),
            vectorInputs: options.vectorInputs ?? {},
            ...(options.signalUnits ? {signalUnits:true} : {}),
            selectedProbeIds: options.selectedProbeIds ?? [],
        },
    };
};

export type ParsedFlowDocument = {
    document: TFlowProject | TModuleConfig;
    kind: "project" | "ir";
    /** Present when an unversioned document was interpreted as legacy v0. */
    migratedFrom?: 0 | 1;
};

const isObject = (value: unknown): value is Record<string, unknown> =>
    typeof value === "object" && value !== null && !Array.isArray(value);

const hasGraph = (value: Record<string, unknown>): boolean => {
    if (!isObject(value.graph)) return false;
    return Array.isArray(value.graph.nodes) && Array.isArray(value.graph.edges);
};

/** Whether two JSON values are equal. The order of an object's keys does not matter. */
const sameEntries = (left: unknown, right: unknown): boolean => {
    if (typeof left !== "object" || typeof right !== "object" || left === null || right === null) return left === right;
    const keys = Object.keys(left);
    return Array.isArray(left) === Array.isArray(right) && keys.length === Object.keys(right).length
        && keys.every(key => Object.hasOwn(right, key)
            && sameEntries((left as Record<string, unknown>)[key], (right as Record<string, unknown>)[key]));
};

/** Parse and migrate legacy unversioned/v1 files to the current document version. */
export const parseFlowDocument = (content: string): ParsedFlowDocument => {
    const value: unknown = JSON.parse(content);
    if (!isObject(value) || !hasGraph(value)) {
        throw new Error("Flow document must contain graph.nodes and graph.edges arrays");
    }

    if (isObject(value.simState)) readVectorSets(value.simState.vectorSets);
    // The editor writes this clocking itself, so opening another one would change the design on the next save.
    if (value.clocking !== undefined && value.clocking !== null && !sameEntries(value.clocking, CLOCKING)) {
        throw new Error("Only the sync rising-edge domain with synchronous active-high reset is supported");
    }
    const rawFormat = value.format;
    validateLibraryMetadata(value.graph as TModuleGraph);
    if (value.libraryLink !== undefined) {
        validateLibraryMetadata({nodes: [{id: "document", data: value} as unknown as TModuleGraph["nodes"][number]], edges: []});
    }
    const rawVersion = value.formatVersion;

    if (rawFormat === undefined && rawVersion === undefined) {
        const isProject = "tests" in value || "simState" in value;
        return {
            document: {
                ...value,
                graph: upgradedGraph(value.graph as unknown as TModuleConfig["graph"]),
                format: isProject ? "flow-project" : "flow-ir",
                formatVersion: isProject
                    ? FLOW_PROJECT_FORMAT_VERSION
                    : FLOW_IR_FORMAT_VERSION,
            } as TFlowProject | TModuleConfig,
            kind: isProject ? "project" : "ir",
            migratedFrom: 0,
        };
    }

    if (rawFormat !== "flow-project" && rawFormat !== "flow-ir") {
        throw new Error(`Unsupported Flow document format: ${String(rawFormat)}`);
    }
    const supportedVersion = rawFormat === "flow-project"
        ? FLOW_PROJECT_FORMAT_VERSION
        : FLOW_IR_FORMAT_VERSION;
    if (rawVersion !== 1 && rawVersion !== supportedVersion) {
        throw new Error(`Unsupported ${rawFormat} format version: ${String(rawVersion)}`);
    }

    return {
        document: {
            ...value,
            formatVersion: supportedVersion,
            graph: upgradedGraph(value.graph as unknown as TModuleConfig["graph"]),
        } as TFlowProject | TModuleConfig,
        kind: rawFormat === "flow-project" ? "project" : "ir",
        ...(rawVersion === 1 ? {migratedFrom: 1 as const} : {}),
    };
};
