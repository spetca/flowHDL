import {blockKind, getBlockContract} from "./BlockContracts.ts";
import type {IPort, TDataType} from "../interfaces/IPort.ts";
import {Block} from "../containers/Block.ts";
import type {TReactFlowNode} from "../types/TReactFlowNode.ts";
import type {Connection} from "@reactflow/core/dist/esm/types/general";
import {inferBinaryArithmetic} from "./TypeInference.ts";
import {
    legacyPortFieldsFromSignalDescriptor,
    signalDescriptorFromLegacyPort,
} from "./SignalType.ts";
import type {SignalDescriptor} from "../interfaces/SignalType.ts";
import {isRAM, ramInputPorts, ramInputRole} from './MemoryConfiguration.ts';

type WS = {
    widthValue: number;
    signed: boolean;
    dataType?: TDataType;
    fractionBits?: number;
    parallelization?: number;
    signal?: SignalDescriptor;
};

const descriptorForPort = (port: IPort): SignalDescriptor =>
    signalDescriptorFromLegacyPort(port);

const arithmeticOutput = (
    operation: "add" | "multiply",
    left: IPort,
    right: IPort,
): WS => {
    const signal = inferBinaryArithmetic(operation, descriptorForPort(left), descriptorForPort(right));
    return {...legacyPortFieldsFromSignalDescriptor(signal), signal};
};

/**
 * Given a block's updated input ports, derive new output port shapes.
 * Returns one entry per output port (in order). Empty array = no auto-derive for this block.
 */
export function deriveOutputs(blockId: string, inputs: IPort[], outputCount = 2): WS[] {
    const get = (id: string) => inputs.find(p => p.id === id) ?? inputs.find(p => p.name === id);
    const clamp = (w: number) => Math.max(1, Math.min(w, 512));

    const eitherComplex = (a?: IPort, b?: IPort): TDataType | undefined =>
        (a?.dataType === "complex" || b?.dataType === "complex") ? "complex" : undefined;

    switch (getBlockContract(blockId)?.inferenceRule) {
        case 'trueDualRAM': {
            const input = get('din_1');
            if (!input) return [];
            const fields = {...legacyPortFieldsFromSignalDescriptor(descriptorForPort(input)), signal:descriptorForPort(input)};
            return [{...fields},{...fields},{widthValue:1,signed:false,dataType:'int',fractionBits:0,parallelization:1}];
        }
        case "ram": {
            const input = get("din_1");
            return input ? Array.from({length:blockId === 'dualRAM' ? 2 : 1},()=>({...legacyPortFieldsFromSignalDescriptor(descriptorForPort(input)), signal: descriptorForPort(input)})) : [];
        }
        case "realImagToComplex":
        case "complexToRealImag":
        case "lanePack":
        case "laneUnpack": {
            if (!inputs[0]) return [];
            const base = inputs[0];
            const complexity = blockId === "realImagToComplex" ? "complex"
                : blockId === "complexToRealImag" ? (base.fractionBits ? "fixed" : "int")
                : base.dataType;
            const lanes = blockId === "lanePack"
                ? inputs.reduce((sum, port) => sum + (port.parallelization ?? 1), 0)
                : blockId === "laneUnpack" ? (base.parallelization ?? 1) / outputCount
                : base.parallelization ?? 1;
            if (!Number.isInteger(lanes) || lanes < 1 || lanes > 32) return [];
            const fields = {widthValue: base.widthValue, signed: base.signed,
                fractionBits: base.fractionBits ?? 0, dataType: complexity, parallelization: lanes};
            const count = blockId === "complexToRealImag" ? 2 : blockId === "laneUnpack" ? outputCount : 1;
            return Array.from({length: count}, () => ({...fields, signal: signalDescriptorFromLegacyPort(fields)}));
        }
        case 'binary_add':
        case 'binary_subtract': {
            const a = get('din_0'), b = get('din_1');
            if (!a || !b || (a.parallelization ?? 1) !== (b.parallelization ?? 1)) return [];
            return [arithmeticOutput("add", a, b)];
        }
        case 'binary_multiply': {
            const a = get('din_0'), b = get('din_1');
            if (!a || !b || (a.parallelization ?? 1) !== (b.parallelization ?? 1)) return [];
            return [arithmeticOutput("multiply", a, b)];
        }
        case 'integer_gain':
        case 'preserve':
        case 'bitwise_unary': {
            const inp = inputs[0];
            if (!inp) return [];
            return [legacyPortFieldsFromSignalDescriptor(descriptorForPort(inp))];
        }
        case 'negate': {
            const inp = inputs[0];
            if (!inp) return [];
            return [{...legacyPortFieldsFromSignalDescriptor(descriptorForPort(inp)),
                widthValue: clamp(inp.widthValue + 1), signed: true}];
        }
        case 'absolute': {
            const inp = inputs[0];
            if (!inp) return [];
            return [{widthValue: inp.widthValue + (inp.dataType === 'complex' && !inp.signed ? 1 : 0),
                signed: false, dataType: inp.dataType === 'complex' ? (inp.fractionBits ? 'fixed' : 'int') : inp.dataType,
                fractionBits: inp.fractionBits, parallelization: inp.parallelization}];
        }
        case 'bitwise_binary': {
            const a = get('din_0'), b = get('din_1');
            if (!a || !b) return [];
            return [{widthValue: Math.max(a.widthValue, b.widthValue), signed: a.signed || b.signed,
                dataType: eitherComplex(a, b), parallelization: a.parallelization ?? 1}];
        }
        case 'declared_output': {
            if (blockId !== 'compare') return [];
            const input = get('din_0');
            if (!input || !get('din_1')) return [];
            return [{widthValue: 1, signed: false, dataType: 'int', fractionBits: 0, parallelization: input.parallelization ?? 1}];
        }
        case 'mux': {
            const d0 = get('din_0');
            if (!d0) return [];
            return [legacyPortFieldsFromSignalDescriptor(descriptorForPort(d0))];
        }
        case 'demux': {
            const inp = get('din_0');
            if (!inp) return [];
            const shape = legacyPortFieldsFromSignalDescriptor(descriptorForPort(inp));
            return [shape, shape];
        }
        case 'concatenate': {
            // Sum all input widths (all ports are data ports, no sel)
            if (inputs.length === 0) return [];
            const total = inputs.reduce((sum, p) => sum + p.widthValue, 0);
            return [{widthValue: clamp(total), signed: false, parallelization: inputs[0].parallelization ?? 1}];
        }
        // bitSlice output width is derived from hi/lo params, handled by PortRebuilder — not here
        default:
            return [];
    }
}

/**
 * On a new connection: copy the source port's width/sign to the target's matching input port,
 * then re-derive the target node's output port widths from its block rules.
 */
export const propagateWidth = (
    connection: Connection,
    nodes: TReactFlowNode[]
): TReactFlowNode[] => {
    const sourceNode = nodes.find(n => n.id === connection.source);
    const targetNode = nodes.find(n => n.id === connection.target);
    if (!sourceNode || !targetNode) return nodes;

    const sourcePort = sourceNode.data.outputPorts.find(p => p.id === connection.sourceHandle);
    if (!sourcePort) return nodes;

    const kind = blockKind(targetNode.data);
    const memory = isRAM(kind);
    const inputs = memory ? ramInputPorts(kind, targetNode.data.params, targetNode.data.inputPorts) : targetNode.data.inputPorts;
    const updatedInputs: IPort[] = inputs.map((p, index) =>
        p.id === connection.targetHandle && (!memory || ramInputRole(kind, index) === 'data')
            ? {
                ...p,
                widthValue: sourcePort.widthValue,
                signed: sourcePort.signed,
                parallelization: sourcePort.parallelization ?? 1,
                dataType: sourcePort.dataType ?? "int",
                fractionBits: sourcePort.fractionBits ?? 0,
                signal: descriptorForPort(sourcePort),
            }
            : p
    );

    const derived = deriveOutputs(kind, updatedInputs, targetNode.data.outputPorts.length);
    // These blocks declare their own numeric format, but operate once per sample.
    const rule = getBlockContract(kind)?.inferenceRule;
    const input = updatedInputs.find(p => p.id === 'din_0');
    const lanes = input?.parallelization ?? 1;
    const updatedOutputs = targetNode.data.outputPorts.map((port, index) => {
        const fields = derived[index] ?? (rule === 'bit_slice' || rule === 'explicit_quantize'
            ? {parallelization: lanes}
            // The designer chooses an accumulator's width. Everything else follows its input.
            : rule === 'accumulate' ? {parallelization: lanes, signed: port.signed || (input?.signed ?? false),
                fractionBits: input?.fractionBits ?? 0, dataType: input?.dataType ?? 'int'}
            : undefined);
        if (!fields) return port;
        const updated = {...port, ...fields};
        return {...updated, signal: descriptorForPort(updated)};
    });

    return nodes.map(n =>
        n.id === targetNode.id
            ? {...n, data: Object.assign(new Block({...n.data, inputPorts: updatedInputs, outputPorts: updatedOutputs}), n.data, {inputPorts: updatedInputs, outputPorts: updatedOutputs})}
            : n
    );
};
