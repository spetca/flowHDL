import type {Edge} from "reactflow";
import type {Connection} from "@reactflow/core/dist/esm/types/general";
import type {IPort} from "../interfaces/IPort.ts";
import type {SignalDescriptor} from "../interfaces/SignalType.ts";
import type {TReactFlowNode} from "../types/TReactFlowNode.ts";
import {blockKind, getBlockContract, parameterValues} from "./BlockContracts.ts";
import {isRAM, ramInputPorts, ramInputRole} from "./MemoryConfiguration.ts";
import {legacyPortFieldsFromSignalDescriptor, signalDescriptorFromLegacyPort} from "./SignalType.ts";
import {accepts, inferOutputs, sameFlow, type OutputType} from "./TypeInference.ts";

type Data = TReactFlowNode["data"];
type Graph = {nodes: TReactFlowNode[]; edges: Edge[]};
type Patch = Partial<Pick<Data, "name" | "params" | "inputPorts" | "outputPorts">>;

const typed = (port: IPort, signal: SignalDescriptor): IPort => {
    const fields = legacyPortFieldsFromSignalDescriptor(signal);
    return {...port, ...fields, signal: signalDescriptorFromLegacyPort(fields)};
};
const typeOf = (port: IPort): SignalDescriptor => signalDescriptorFromLegacyPort(port);
const sameType = (a: IPort, b: IPort): boolean => JSON.stringify(typeOf(a)) === JSON.stringify(typeOf(b));
const replaced = (data: Data, patch: Partial<Data>): Data =>
    Object.assign(Object.create(Object.getPrototypeOf(data)), data, patch);

/** A linked library is a pinned snapshot, so its interface never follows the design around it. */
const pinned = (data: Data): boolean => data.libraryLink?.state === "linked";

/** The constants that a block multiplies its input by. The compiler reports a value that is not a number. */
function inputFactors(rule: string, values: Record<string, unknown>): number[] {
    if (rule === "integer_gain") return [Number(values.gain)];
    if (rule === "fir_declared_output") return String(values.coefficients).split(",").map(Number);
    return rule === "accumulate" ? [1] : [];
}

/** The types that a primitive's inputs and parameters ask of its outputs. */
function inferred(data: Data, inputs: IPort[], wired?: Set<string>): OutputType[] | undefined {
    const kind = blockKind(data), contract = getBlockContract(kind);
    if (!contract) return undefined;
    const controls = Object.keys(contract.interface.controlInputs);
    const shift = kind === "bitShiftLeft" || kind === "bitShiftRight";
    let ports = inputs.filter(port => !controls.includes(port.id) && !(shift && port.id === "amount"));
    // An open input still has its default format, which says nothing about the design.
    if (wired && ["mux", "bitwise_binary"].includes(contract.inferenceRule) && ports.some(port => wired.has(port.id)))
        ports = ports.filter(port => wired.has(port.id));
    const values = parameterValues(data.params, contract);
    try {
        return inferOutputs(contract.inferenceRule, values, ports.map(typeOf), data.outputPorts.map(typeOf),
            inputFactors(contract.inferenceRule, values));
    } catch {
        return undefined; // Inputs that do not fit together change nothing. Validation explains them.
    }
}

/**
 * Output ports after a change of inputs or parameters. An output that followed the old inputs follows the new
 * ones. A format that the designer chose stays for as long as the block accepts it.
 */
function derivedOutputs(before: Data, after: Data, wired: Set<string>, firstWire: boolean): IPort[] {
    const next = inferred(after, after.inputPorts, wired);
    if (!next) return after.outputPorts;
    const earlier = [inferred(before, before.inputPorts), inferred(before, before.inputPorts, wired)];
    return after.outputPorts.map((port, index) => {
        const output = next[index];
        if (!output) return port;
        const declared = typeOf(port);
        // Until the first wire, an output has the format that the library block comes with.
        const followed = firstWire || earlier.some(types => types?.[index] && sameType(port, typed(port, types[index].signal)));
        const chosen = {type: {...output.signal.type, scalar: declared.type.scalar}, timing: output.signal.timing};
        const result = typed(port, !followed && accepts(output, declared) ? chosen : output.signal);
        return sameType(port, result) ? port : result;
    });
}

/** Take the new types of some inputs and work out everything else in the block. */
function withInputs(before: Data, types: Map<string, IPort>, wired: Set<string>, firstWire = false): Data {
    if (pinned(before)) return before;
    const kind = blockKind(before), memory = isRAM(kind);
    const current = memory ? ramInputPorts(kind, before.params, before.inputPorts) : before.inputPorts;
    const inputPorts = current.map((port, index) => {
        const source = types.get(port.id);
        if (!source || (memory && ramInputRole(kind, index) !== "data")) return port;
        return sameType(port, source) ? port : typed(port, typeOf(source));
    });
    if (inputPorts.every((port, index) => sameType(port, before.inputPorts[index]))) return withDerived(before, before, wired, firstWire);
    const after = replaced(before, {inputPorts});
    return before.graph ? withInterior(after) : withDerived(before, after, wired, firstWire);
}

function withDerived(before: Data, after: Data, wired: Set<string>, firstWire = false): Data {
    if (after.graph) return after;
    const outputPorts = derivedOutputs(before, after, wired, firstWire);
    return outputPorts.every((port, index) => port === after.outputPorts[index]) ? after : replaced(after, {outputPorts});
}

/** Pass a subsystem's new input types through the graph inside it. */
function withInterior(data: Data): Data {
    const ports = new Map(data.inputPorts.flatMap(port => port.boundaryRef ? [[port.boundaryRef.nodeId, port] as const] : []));
    const changed: string[] = [];
    const nodes = data.graph!.nodes.map(node => {
        const outer = node.data.id === "inPort" ? ports.get(node.id) : undefined;
        if (!outer || sameType(node.data.outputPorts[0], outer)) return node;
        changed.push(node.id);
        return {...node, data: replaced(node.data, {outputPorts: [typed(node.data.outputPorts[0], typeOf(outer))]})};
    });
    const graph = {...data.graph!, nodes: propagateTypes({nodes, edges: data.graph!.edges}, changed)};
    const sinks = new Map(graph.nodes.filter(node => node.data.id === "outPort").map(node => [node.id, node.data.inputPorts[0]]));
    return replaced(data, {graph, outputPorts: data.outputPorts.map(port => {
        const inner = port.boundaryRef && sinks.get(port.boundaryRef.nodeId);
        return !inner || sameType(port, inner) ? port : typed(port, typeOf(inner));
    })});
}

/** The blocks downstream of `starts`, each after its drivers except where a feedback loop closes. */
function downstream(edges: Edge[], starts: string[]): string[] {
    const targets = new Map<string, string[]>();
    for (const {source, target} of edges) targets.set(source, [...targets.get(source) ?? [], target]);
    const visited = new Set<string>(), finished: string[] = [];
    for (const start of starts) {
        if (visited.has(start)) continue;
        visited.add(start);
        const stack = [{id: start, next: 0}];
        while (stack.length) {
            const top = stack[stack.length - 1], target = targets.get(top.id)?.[top.next++];
            if (target === undefined) finished.push(stack.pop()!.id);
            else if (!visited.has(target)) {
                visited.add(target);
                stack.push({id: target, next: 0});
            }
        }
    }
    return finished.reverse();
}

/**
 * Update every block downstream of `changed` to the new types of its inputs.
 *
 * A feedback loop is followed until its types settle. A loop that adds bits on every round has no solution, so its
 * closing wire keeps its old format there and validation points at it: the loop needs a Quantize block.
 */
export function propagateTypes({nodes, edges}: Graph, changed: string[]): TReactFlowNode[] {
    const original = new Map(nodes.map(node => [node.id, node.data]));
    const order = downstream(edges, changed).filter(id => original.has(id));
    const position = new Map(order.map((id, index) => [id, index]));
    const incoming = new Map<string, Edge[]>();
    for (const edge of edges) incoming.set(edge.target, [...incoming.get(edge.target) ?? [], edge]);

    const round = (current: Map<string, Data>, closeLoops: boolean): Map<string, Data> => {
        const next = new Map(current);
        for (const id of order) {
            const types = new Map<string, IPort>();
            const wires = incoming.get(id) ?? [];
            for (const edge of wires) {
                const from = position.get(edge.source);
                if (from === undefined || (from >= position.get(id)! && !closeLoops)) continue;
                const port = next.get(edge.source)!.outputPorts.find(item => item.id === edge.sourceHandle);
                if (port) types.set(edge.targetHandle ?? "", port);
            }
            if (types.size) next.set(id, withInputs(original.get(id)!, types, new Set(wires.map(edge => edge.targetHandle ?? ""))));
        }
        return next;
    };
    const ports = (state: Map<string, Data>) => JSON.stringify(order.map(id =>
        [state.get(id)!.inputPorts, state.get(id)!.outputPorts].map(list => list.map(typeOf))));

    const open = round(original, false);
    let result = open;
    if (edges.some(edge => (position.get(edge.source) ?? -1) >= (position.get(edge.target) ?? Infinity))) {
        const closed = round(open, true), again = round(closed, true);
        result = ports(closed) === ports(again) ? again : open;
    }
    return nodes.map(node => result.get(node.id) === node.data ? node : {...node, data: result.get(node.id)!});
}

/** A field can be empty or out of range while the designer types. Types follow once every port has one. */
function unlessIncomplete(nodes: TReactFlowNode[], update: () => TReactFlowNode[]): TReactFlowNode[] {
    try {
        return update();
    } catch {
        return nodes;
    }
}

/** A new wire gives its target the source's type, and that change continues through the graph. */
export function connectTypes({nodes, edges}: Graph, connection: Connection): TReactFlowNode[] {
    const source = nodes.find(node => node.id === connection.source)?.data.outputPorts.find(port => port.id === connection.sourceHandle);
    const target = nodes.find(node => node.id === connection.target);
    if (!source || !target) return nodes;
    const handles = edges.filter(edge => edge.target === target.id).map(edge => edge.targetHandle ?? "");
    const wired = new Set([...handles, connection.targetHandle ?? ""]);
    const controls = Object.keys(getBlockContract(blockKind(target.data))?.interface.controlInputs ?? {});
    const firstWire = handles.every(handle => controls.includes(handle));
    return unlessIncomplete(nodes, () => {
        const data = withInputs(target.data, new Map([[connection.targetHandle ?? "", source]]), wired, firstWire);
        return propagateTypes({nodes: nodes.map(node => node === target ? {...node, data} : node), edges}, [target.id]);
    });
}

/** Apply an edit from the block panel. Changed parameters or inputs also decide the block's own outputs. */
export function editBlock({nodes, edges}: Graph, id: string, patch: Patch): TReactFlowNode[] {
    const node = nodes.find(item => item.id === id);
    if (!node) return nodes;
    const wired = new Set(edges.filter(edge => edge.target === id).map(edge => edge.targetHandle ?? ""));
    const edited = replaced(node.data, patch);
    const withData = (data: Data) => nodes.map(item => item === node ? {...node, data} : item);
    if (!patch.params && !patch.inputPorts && !patch.outputPorts) return withData(edited);
    return unlessIncomplete(withData(edited), () => {
        const own = patch.params || patch.inputPorts ? withDerived(node.data, edited, wired) : edited;
        return propagateTypes({nodes: withData(own), edges}, [id]);
    });
}
