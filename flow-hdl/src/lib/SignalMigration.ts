import {authoredEdge} from "./HardwareGraph.ts";
import type {TModuleGraph} from "../types/TModuleConfig.ts";
import type {IPort, PortFormat} from "../interfaces/IPort.ts";
import type {TReactFlowNode} from "../types/TReactFlowNode.ts";
import type {SignalDescriptor} from "../interfaces/SignalType.ts";
import {orderedPorts} from "./PortOrder.ts";
import {signalFormat, signalOf} from "./SignalType.ts";

type JsonRecord = Record<string, unknown>;

const isObject = (value: unknown): value is JsonRecord =>
    typeof value === "object" && value !== null && !Array.isArray(value);

const OLD_FIELDS = {widthValue: "number", signed: "boolean", parallelization: "number", dataType: "string", fractionBits: "number"};
const DATA_TYPES = ["int", "fixed", "float", "complex"];

/** Files from before 0.8 state a port's format in fields of its own, which win over a descriptor beside them. */
const upgradedPort = (port: unknown): unknown => {
    if (!isObject(port)) return port;
    const {widthValue, signed, parallelization, dataType, fractionBits, ...rest} = port;
    const fields = Object.fromEntries(Object.entries({widthValue, signed, parallelization, dataType, fractionBits})
        .filter(([, value]) => value !== undefined)) as Partial<PortFormat>;
    for (const [name, type] of Object.entries(OLD_FIELDS)) {
        const value = port[name];
        if (value !== undefined && (typeof value !== type || (name === "dataType" && !DATA_TYPES.includes(value as string)))) {
            throw new Error(`Port ${String(port.name ?? port.id)} has an invalid ${name}: ${JSON.stringify(value)}`);
        }
    }
    const complete = Object.keys(fields).length === Object.keys(OLD_FIELDS).length;
    const stated = isObject(port.signal) && !complete ? signalFormat(port.signal as unknown as SignalDescriptor)
        : {widthValue: 16, signed: true};
    return {...rest, signal: signalOf({...stated, ...fields})};
};

const upgradedNode = (node: TReactFlowNode): TReactFlowNode => {
    const data = node.data as unknown as JsonRecord;
    const nestedGraph = isObject(data.graph)
        ? upgradedGraph(data.graph as unknown as TModuleGraph)
        : undefined;

    const portsWithReferences = (collection: "inputPorts" | "outputPorts"): unknown[] => {
        const ports = Array.isArray(data[collection]) ? data[collection].map(upgradedPort) : [];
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

/** Bring a saved graph to the current form, with one descriptor per port. Returns a fresh graph, subsystems included. */
export const upgradedGraph = (graph: TModuleGraph): TModuleGraph => ({
    ...(graph.dataLatency !== undefined && {dataLatency: graph.dataLatency}),
    ...(graph.gradientDelay !== undefined && {gradientDelay: graph.gradientDelay}),
    nodes: (graph.nodes ?? []).map(upgradedNode),
    edges: (graph.edges ?? []).map(authoredEdge),
});
