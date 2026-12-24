import {authoredEdge} from "./HardwareGraph.ts";
import type {TModuleGraph} from "../types/TModuleConfig.ts";
import type {IPort} from "../interfaces/IPort.ts";
import type {TReactFlowNode} from "../types/TReactFlowNode.ts";
import type {SignalDescriptor} from "../interfaces/SignalType.ts";
import {orderedPorts} from "./PortOrder.ts";
import {legacyPortFieldsFromSignalDescriptor, signalDescriptorFromLegacyPort} from "./SignalType.ts";

type JsonRecord = Record<string, unknown>;

const isObject = (value: unknown): value is JsonRecord =>
    typeof value === "object" && value !== null && !Array.isArray(value);

const enrichPort = (port: unknown): unknown => {
    if (!isObject(port)) return port;
    // Imported IR may supply only a descriptor. Explicit editor field edits take precedence.
    const value = isObject(port.signal) && (port.widthValue === undefined || port.signed === undefined ||
        port.parallelization === undefined || port.dataType === undefined || port.fractionBits === undefined)
        ? {...legacyPortFieldsFromSignalDescriptor(port.signal as unknown as SignalDescriptor), ...port}
        : port;
    const widthValue = typeof value.widthValue === "number" ? value.widthValue : 16;
    const signed = typeof value.signed === "boolean" ? value.signed : true;
    const parallelization = typeof value.parallelization === "number" ? value.parallelization : 1;
    const dataType = value.dataType === "fixed" || value.dataType === "float" || value.dataType === "complex"
        ? value.dataType
        : "int";
    const fractionBits = typeof value.fractionBits === "number" ? value.fractionBits : 0;

    return {
        ...value,
        signal: signalDescriptorFromLegacyPort({
            widthValue,
            signed,
            parallelization,
            dataType,
            fractionBits,
        }),
    };
};

const enrichNode = (node: TReactFlowNode): TReactFlowNode => {
    const data = node.data as unknown as JsonRecord;
    const nestedGraph = isObject(data.graph)
        ? withCanonicalSignalsFromLegacy(data.graph as unknown as TModuleGraph)
        : undefined;

    const portsWithReferences = (collection: "inputPorts" | "outputPorts"): unknown[] => {
        const ports = Array.isArray(data[collection]) ? data[collection].map(enrichPort) : [];
        if (!nestedGraph || ports.some(port => isObject(port) && "boundaryRef" in port)) return ports;
        const input = collection === "inputPorts";
        const inner = nestedGraph.nodes
            .filter(child => child.data.id === (input ? "inPort" : "outPort"))
            .flatMap(child => (input ? child.data.outputPorts : child.data.inputPorts)
                .map(port => ({nodeId: child.id, portId: port.id})));
        // Do not fabricate a partial mapping for a malformed interface.
        if (inner.length !== ports.length) return ports;
        return ports.map((port, index) => isObject(port) ? {...port, boundaryRef: inner[index]} : port);
    };

    const ports = (collection: "inputPorts" | "outputPorts") =>
        orderedPorts(node.data, portsWithReferences(collection) as IPort[]);

    return {
        ...node,
        data: {
            ...data,
            inputPorts: ports("inputPorts"),
            outputPorts: ports("outputPorts"),
            ...(nestedGraph ? {graph: nestedGraph} : {}),
        },
    } as TReactFlowNode;
};

/**
 * Transitional v2 migration: derive canonical descriptors from legacy port fields.
 * Returns a fresh graph and recursively processes subsystem graphs.
 */
export const withCanonicalSignalsFromLegacy = (graph: TModuleGraph): TModuleGraph => ({
    ...(graph.dataLatency !== undefined && {dataLatency: graph.dataLatency}),
    ...(graph.gradientDelay !== undefined && {gradientDelay: graph.gradientDelay}),
    nodes: (graph.nodes ?? []).map(enrichNode),
    edges: (graph.edges ?? []).map(authoredEdge),
});
