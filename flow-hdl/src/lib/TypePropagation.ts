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
function inputFactors(rule: string, values: Record<string, unknown>, params: Data["params"]): number[] {
    if (rule === "integer_gain") return [Number(values.gain)];
    if (rule !== "fir_declared_output") return rule === "accumulate" ? [1] : [];
    // Without fraction bits, an older design holds integers.
    const scale = params.some(param => param.id === "coefficientFractionBits") ? 2 ** Number(values.coefficientFractionBits) : 1;
    const quantized = String(values.coefficients).split(",").map(text => Number(text) * scale);
    return quantized.map(value => Math.abs(value) <= 0.5 ? 0 : value); // Half rounds to even, so to zero.
}

/** The inputs that take part in the type rule, in port order. */
function dataInputs(data: Data): IPort[] {
    const kind = blockKind(data), controls = Object.keys(getBlockContract(kind)?.interface.controlInputs ?? {});
    const shift = kind === "bitShiftLeft" || kind === "bitShiftRight";
    return data.inputPorts.filter(port => !controls.includes(port.id) && !(shift && port.id === "amount"));
}

/**
 * Input ports where each one without a known type takes what the rule needs from one that has it. An open input
 * still has its library format, and the closing wire of a loop its old one. Neither says anything about the design.
 */
function assumeInputs(data: Data, known: (port: IPort) => boolean): IPort[] {
    const rule = getBlockContract(blockKind(data))?.inferenceRule ?? "";
    const inputs = dataInputs(data), like = inputs.find(known);
    if (!like || isRAM(blockKind(data))) return data.inputPorts;
    const {type, timing} = typeOf(like);
    const wholeFormat = ["mux", "bitwise_binary", "realImagToComplex", "lanePack"].includes(rule);
    const anyComplexity = ["binary_add", "binary_subtract", "binary_multiply"].includes(rule);
    return data.inputPorts.map(port => {
        if (!inputs.includes(port) || known(port)) return port;
        const own = typeOf(port);
        return typed(port, wholeFormat ? {type, timing}
            : {type: {...own.type, complexity: anyComplexity ? own.type.complexity : type.complexity}, timing});
    });
}

/** The types that a primitive's inputs and parameters ask of its outputs. */
function inferred(data: Data, wired?: Set<string>): OutputType[] | undefined {
    const contract = getBlockContract(blockKind(data));
    if (!contract) return undefined;
    const inputs = dataInputs(wired ? replaced(data, {inputPorts: assumeInputs(data, port => wired.has(port.id))}) : data);
    const values = parameterValues(data.params, contract);
    try {
        return inferOutputs(contract.inferenceRule, values, inputs.map(typeOf), data.outputPorts.map(typeOf),
            inputFactors(contract.inferenceRule, values, data.params));
    } catch {
        return undefined; // Inputs that do not fit together change nothing. Validation explains them.
    }
}

/** What decides whether an output format was the designer's choice. */
type Origins = {
    wiredBefore: Set<string>;
    wired: Set<string>;
    /** Ignore choices, to find the types that the design asks for by itself. */
    follow?: boolean;
    /** For a block that closes a feedback loop: its inputs from outside, and its outputs without any choice. */
    loop?: {entering: Set<string>; natural: IPort[]};
};

/**
 * Output ports after a change of inputs or parameters. They follow the new types, except that a format that the
 * designer chose stays for as long as the block accepts it. A format was chosen if the block accepted it before
 * the change and did not ask for it. In a loop the choice comes back as an input, so there the block asks for it too.
 */
function derivedOutputs(before: Data, after: Data, {wiredBefore, wired, follow, loop}: Origins): IPort[] {
    const next = inferred(after, wired);
    if (!next) return after.outputPorts;
    const earlier = [inferred(before), inferred(before, wiredBefore)].filter(types => types !== undefined);
    const fromOutside = loop && inferred(before, loop.entering);
    return after.outputPorts.map((port, index) => {
        const output = next[index];
        if (!output) return port;
        const declared = typeOf(port);
        const deviates = (types: OutputType[]) => accepts(types[index], declared) && !sameType(port, typed(port, types[index].signal));
        const chosen = !follow && ((earlier.length > 0 && earlier.every(deviates))
            || (!!fromOutside && deviates(fromOutside) && !sameType(port, loop!.natural[index])));
        const kept = {type: {...output.signal.type, scalar: declared.type.scalar}, timing: output.signal.timing};
        const result = typed(port, chosen && accepts(output, declared) ? kept : output.signal);
        return sameType(port, result) ? port : result;
    });
}

/** Take the new types of some inputs and work out everything else in the block. */
function withInputs(before: Data, types: Map<string, IPort>, origins: Origins): Data {
    if (pinned(before)) return before;
    const kind = blockKind(before), memory = isRAM(kind);
    const current = memory ? ramInputPorts(kind, before.params, before.inputPorts) : before.inputPorts;
    const inputPorts = current.map((port, index) => {
        const source = types.get(port.id);
        if (!source || (memory && ramInputRole(kind, index) !== "data")) return port;
        return sameType(port, source) ? port : typed(port, typeOf(source));
    });
    const same = inputPorts.every((port, index) => sameType(port, before.inputPorts[index]));
    const after = same ? before : replaced(before, {inputPorts});
    return before.graph && !same ? withInterior(after) : withDerived(before, after, origins);
}

function withDerived(before: Data, after: Data, origins: Origins): Data {
    if (after.graph) return after;
    const outputPorts = derivedOutputs(before, after, origins);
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

type Wire = Pick<Edge, "source" | "target">;

const handles = (edges: Edge[]): Set<string> => new Set(edges.map(edge => edge.targetHandle ?? ""));

/** The blocks downstream of `starts`, each after its drivers except where a feedback loop closes. */
function downstream(wires: Wire[], starts: string[]): string[] {
    const targets = new Map<string, string[]>();
    for (const {source, target} of wires) {
        if (!targets.has(source)) targets.set(source, []);
        targets.get(source)!.push(target);
    }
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

/** Split `order` into groups, drivers first. Blocks share a group if a feedback loop connects them. */
function loopGroups(wires: Wire[], order: string[]): string[][] {
    const affected = new Set(order), grouped = new Set<string>();
    const sources = new Map<string, string[]>(order.map(id => [id, []]));
    for (const {source, target} of wires) if (affected.has(source)) sources.get(target)?.push(source);
    return order.flatMap(first => {
        if (grouped.has(first)) return [];
        grouped.add(first);
        const group = [first];
        for (const id of group) for (const source of sources.get(id)!) if (!grouped.has(source)) {
            grouped.add(source);
            group.push(source);
        }
        return [group];
    });
}

/**
 * Update every block downstream of `changed` to the new types of its inputs. `added` is a wire in `edges` that
 * was just drawn.
 *
 * Types enter a feedback loop from outside it and go round until they settle. A loop that adds bits on every round
 * has no solution, so its closing wire disagrees and validation points at it: the loop needs a Quantize block.
 */
export function propagateTypes({nodes, edges}: Graph, changed: string[], added?: Edge): TReactFlowNode[] {
    const original = new Map(nodes.map(node => [node.id, node.data]));
    const wires = edges.filter(edge => original.has(edge.source) && original.has(edge.target));
    const order = downstream(wires, changed.filter(id => original.has(id)));
    const affected = new Set(order);
    const incoming = new Map<string, Edge[]>(order.map(id => [id, []]));
    for (const edge of wires) incoming.get(edge.target)?.push(edge);
    const state = new Map(original);

    /** Update one block. A wire that is still open brings no type, so the block assumes one. */
    const update = (id: string, open: Set<Edge>, loop?: Origins["loop"]) => {
        const list = incoming.get(id)!;
        const sources = list.filter(edge => affected.has(edge.source) || edge === added);
        const wiredBefore = handles(list.filter(edge => edge !== added));
        step(id, state, sources, open, {wiredBefore, wired: handles(list), loop});
    };
    const step = (id: string, current: Map<string, Data>, sources: Edge[], open: Set<Edge>, origins: Origins) => {
        const before = original.get(id)!;
        const types = new Map<string, IPort>();
        for (const edge of sources) {
            const port = !open.has(edge) && current.get(edge.source)!.outputPorts.find(item => item.id === edge.sourceHandle);
            if (port) types.set(edge.targetHandle ?? "", port);
        }
        const waiting = handles(sources.filter(edge => open.has(edge)));
        if (waiting.size) {
            const inputPorts = before.inputPorts.map(port => types.has(port.id) ? typed(port, typeOf(types.get(port.id)!)) : port);
            const assumed = assumeInputs(replaced(before, {inputPorts}), port => origins.wired.has(port.id) && !waiting.has(port.id));
            for (const port of assumed) if (waiting.has(port.id)) types.set(port.id, port);
        }
        if (types.size) current.set(id, withInputs(before, types, origins));
    };

    /** Go round a loop until its types settle, or keep the first round. */
    const settle = (path: string[], closing: Set<Edge>, current: Map<string, Data>, visit: (id: string, open: Set<Edge>) => void) => {
        const round = (open: Set<Edge>) => path.forEach(id => visit(id, open));
        const ports = () => JSON.stringify(path.map(id =>
            [current.get(id)!.inputPorts, current.get(id)!.outputPorts].map(list => list.map(typeOf))));
        round(closing);
        const opened = path.map(id => [id, current.get(id)!] as const);
        // Each round carries a type over at least one more closing wire.
        for (let left = closing.size + 1, last = ports(); left; left--) {
            round(new Set());
            const now = ports();
            if (now === last) return;
            last = now;
        }
        for (const [id, data] of opened) current.set(id, data);
    };

    for (const group of loopGroups(wires, order)) {
        const members = new Set(group);
        const inside = wires.filter(edge => members.has(edge.source) && members.has(edge.target));
        if (!inside.length) {
            update(group[0], new Set());
            continue;
        }
        const enters = group.filter(id => dataInputs(original.get(id)!).some(port =>
            incoming.get(id)!.some(edge => edge.targetHandle === port.id && !members.has(edge.source))));
        const path = downstream(inside, [...enters, ...group]);
        const position = new Map(path.map((id, index) => [id, index]));
        const closing = new Set(inside.filter(edge => position.get(edge.source)! >= position.get(edge.target)!));

        // The loop as it was, had the designer chosen nothing.
        const natural = new Map(original);
        const earlier = inside.filter(edge => edge !== added);
        settle(path, closing, natural, (id, open) => {
            const wired = handles(incoming.get(id)!.filter(edge => edge !== added));
            step(id, natural, earlier.filter(edge => edge.target === id), open, {wiredBefore: wired, wired, follow: true});
        });
        settle(path, closing, state, (id, open) => {
            const own = incoming.get(id)!, back = own.filter(edge => closing.has(edge));
            update(id, open, back.length ? {entering: handles(own.filter(edge => edge !== added && !closing.has(edge))),
                natural: natural.get(id)!.outputPorts} : undefined);
        });
    }
    return nodes.map(node => state.get(node.id) === node.data ? node : {...node, data: state.get(node.id)!});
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
    const {source, target} = connection;
    if (!source || !target) return nodes;
    const added: Edge = {...connection, source, target, id: ""};
    return unlessIncomplete(nodes, () => propagateTypes({nodes, edges: [...edges, added]}, [target], added));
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
        const own = patch.params || patch.inputPorts ? withDerived(node.data, edited, {wiredBefore: wired, wired}) : edited;
        return propagateTypes({nodes: withData(own), edges}, [id]);
    });
}
