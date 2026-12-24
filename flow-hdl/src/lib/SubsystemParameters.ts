import type {Edge} from "reactflow";
import type {TParam} from "../types/TBlockProps.ts";
import type {TReactFlowNode} from "../types/TReactFlowNode.ts";
import {blockKind} from "./BlockContracts.ts";
import {rebuildPorts} from "./PortRebuilder.ts";
import {signalOf, signalFormat, sameSignal} from "./SignalType.ts";
import {editBlock, propagateTypes} from "./TypePropagation.ts";

type Graph = {nodes: TReactFlowNode[]; edges: Edge[]};
export type ParameterValue = TParam["value"];

const NAME = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;

/** Why a name cannot be given to a new parameter, or null. */
export function parameterNameError(name: string, declared: TParam[]): string | null {
    if (!NAME.test(name)) return "Use letters, digits and underscores. Start with a letter or underscore.";
    return declared.some(param => param.id === name) ? `'${name}' already exists.` : null;
}

/** A parameter keeps its own value again. */
export function unbound(param: TParam): TParam {
    const {parameter: _name, ...own} = param;
    return own as TParam;
}

/** The parameters with the values of the subsystem parameters that they use, or the same array if none changed. */
function resolved(params: TParam[], scope: TParam[]): TParam[] {
    const next = params.map(param => {
        const source = param.parameter === undefined ? undefined : scope.find(item => item.id === param.parameter);
        return !source || source.value === param.value ? param : {...param, value: source.value} as TParam;
    });
    return next.some((param, index) => param !== params[index]) ? next : params;
}

/** The ports for new parameters. A value that no port can follow changes none, and validation explains it. */
function portsFor(data: TReactFlowNode["data"], params: TParam[]): ReturnType<typeof rebuildPorts> {
    try {
        return rebuildPorts(blockKind(data), params, data.inputPorts, data.outputPorts);
    } catch {
        return null;
    }
}

/** Rewrite the inside of a subsystem, and state its new output types outside. */
function withInside(graph: Graph, id: string): Graph {
    const node = graph.nodes.find(item => item.id === id)!;
    const before = {nodes: node.data.graph!.nodes, edges: node.data.graph!.edges};
    const inside = bindParameters(before, node.data.params ?? []);
    if (inside === before) return graph;
    const sinks = new Map(inside.nodes.filter(item => item.data.id === "outPort").map(item => [item.id, item.data.inputPorts[0]]));
    const outputPorts = node.data.outputPorts.map(port => {
        const inner = port.boundaryRef && sinks.get(port.boundaryRef.nodeId);
        return !inner || sameSignal(inner.signal, port.signal) ? port : {...port, signal: signalOf(signalFormat(inner.signal))};
    });
    const data = Object.assign(Object.create(Object.getPrototypeOf(node.data)), node.data,
        {graph: {...node.data.graph, ...inside}, outputPorts});
    const nodes = graph.nodes.map(item => item === node ? {...item, data} : item);
    const same = outputPorts.every((port, index) => port === node.data.outputPorts[index]);
    return {...graph, nodes: same ? nodes : propagateTypes({nodes, edges: graph.edges}, [id])};
}

/**
 * Give every block the value of the subsystem parameter that it names, at all levels. `scope` holds the parameters
 * of the subsystem that owns this graph. Ports and types follow as if the designer had typed each value.
 * Returns the same graph if every block already has its value.
 */
export function bindParameters(graph: Graph, scope: TParam[]): Graph {
    let current = graph;
    for (const {id} of graph.nodes) {
        const data = current.nodes.find(node => node.id === id)!.data;
        const params = resolved(data.params ?? [], scope);
        if (params !== data.params && data.params) {
            const nodes = editBlock(current, id, {params, ...portsFor(data, params)});
            const edited = nodes.find(node => node.id === id)!.data;
            const inputs = new Set(edited.inputPorts.map(port => port.id)), outputs = new Set(edited.outputPorts.map(port => port.id));
            const edges = current.edges.filter(edge => (edge.target !== id || inputs.has(edge.targetHandle ?? ""))
                && (edge.source !== id || outputs.has(edge.sourceHandle ?? "")));
            current = {nodes, edges: edges.length === current.edges.length ? current.edges : edges};
        }
        if (data.graph) current = withInside(current, id);
    }
    return current;
}

/** Blocks directly in this graph that used a parameter keep its last value as their own. */
export function releaseParameter(nodes: TReactFlowNode[], name: string): TReactFlowNode[] {
    return nodes.map(node => !node.data.params?.some(param => param.parameter === name) ? node : {...node,
        data: Object.assign(Object.create(Object.getPrototypeOf(node.data)), node.data,
            {params: node.data.params.map(param => param.parameter === name ? unbound(param) : param)})});
}

/** What a new subsystem around these blocks has to declare, so that they keep the values of the level they leave. */
export const passedParameters = (nodes: TReactFlowNode[], scope: TParam[]): TParam[] => {
    const names = new Set(nodes.flatMap(node => (node.data.params ?? []).map(param => param.parameter)));
    return scope.filter(param => names.has(param.id)).map(param => ({...param, parameter: param.id}));
};

/** The parameters that a block's own parameter can use: those that hold the same kind of value. */
export const usable = (param: TParam, scope: TParam[]): TParam[] =>
    scope.filter(item => typeof item.value === typeof param.value);
