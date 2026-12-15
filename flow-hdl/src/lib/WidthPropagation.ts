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
    port.signal ?? signalDescriptorFromLegacyPort(port);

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

    switch (blockId) {
        case 'trueDualRAM': {
            const input = get('din_1');
            if (!input) return [];
            const fields = {...legacyPortFieldsFromSignalDescriptor(descriptorForPort(input)), signal:descriptorForPort(input)};
            return [{...fields},{...fields},{widthValue:1,signed:false,dataType:'int',fractionBits:0,parallelization:1}];
        }
        case "simpleDualRAM":
        case "dualRAM":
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
        case 'adder':
        case 'subtractor': {
            const a = get('din_0'), b = get('din_1');
            if (!a || !b) return [];
            return [arithmeticOutput("add", a, b)];
        }
        case 'multiplier': {
            const a = get('din_0'), b = get('din_1');
            if (!a || !b) return [];
            return [arithmeticOutput("multiply", a, b)];
        }
        case 'gain':
        case 'delay':
        case 'bitShiftLeft':
        case 'bitShiftRight':
        case 'bitRotate':
        case 'logicalNot': {
            const inp = inputs[0];
            if (!inp) return [];
            return [{widthValue: inp.widthValue, signed: inp.signed, dataType: inp.dataType, fractionBits: inp.fractionBits}];
        }
        case 'negate': {
            const inp = inputs[0];
            if (!inp) return [];
            return [{widthValue: clamp(inp.widthValue + 1), signed: true, dataType: inp.dataType}];
        }
        case 'abs': {
            const inp = inputs[0];
            if (!inp) return [];
            return [{widthValue: inp.widthValue + (inp.dataType === 'complex' && !inp.signed ? 1 : 0),
                signed: false, dataType: inp.dataType === 'complex' ? (inp.fractionBits ? 'fixed' : 'int') : inp.dataType,
                fractionBits: inp.fractionBits, parallelization: inp.parallelization}];
        }
        case 'logicalAnd':
        case 'logicalOr':
        case 'logicalXor': {
            const a = get('din_0'), b = get('din_1');
            if (!a || !b) return [];
            return [{widthValue: Math.max(a.widthValue, b.widthValue), signed: a.signed || b.signed,
                dataType: eitherComplex(a, b)}];
        }
        case 'compare': {
            if (!get('din_0') || !get('din_1')) return [];
            return [{widthValue: 1, signed: false, dataType: 'int', fractionBits: 0, parallelization: 1}];
        }
        case 'mux2': {
            const a = get('din_0');
            if (!a) return [];
            return [{widthValue: a.widthValue, signed: a.signed, dataType: a.dataType}];
        }
        case 'muxN':
        case 'multiportSwitch': {
            const d0 = get('din_0');
            if (!d0) return [];
            return [{widthValue: d0.widthValue, signed: d0.signed, dataType: d0.dataType}];
        }
        case 'demux2': {
            const inp = get('din_0');
            if (!inp) return [];
            return [{widthValue: inp.widthValue, signed: inp.signed, dataType: inp.dataType},
                    {widthValue: inp.widthValue, signed: inp.signed, dataType: inp.dataType}];
        }
        case 'bitConcat': {
            // Sum all input widths (all ports are data ports, no sel)
            if (inputs.length === 0) return [];
            const total = inputs.reduce((sum, p) => sum + p.widthValue, 0);
            return [{widthValue: clamp(total), signed: false}];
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

    const memory = isRAM(targetNode.data.id);
    const inputs = memory ? ramInputPorts(targetNode.data.id, targetNode.data.params, targetNode.data.inputPorts) : targetNode.data.inputPorts;
    const updatedInputs: IPort[] = inputs.map((p, index) =>
        p.id === connection.targetHandle && (!memory || ramInputRole(targetNode.data.id, index) === 'data')
            ? {
                ...p,
                widthValue: sourcePort.widthValue,
                signed: sourcePort.signed,
                parallelization: sourcePort.parallelization ?? 1,
                dataType: sourcePort.dataType ?? "int",
                fractionBits: sourcePort.fractionBits ?? 0,
                signal: sourcePort.signal ?? signalDescriptorFromLegacyPort(sourcePort),
            }
            : p
    );

    const derived = deriveOutputs(targetNode.data.id, updatedInputs, targetNode.data.outputPorts.length);
    const updatedOutputs: IPort[] = derived.length > 0
        ? targetNode.data.outputPorts.map((p, i) => derived[i] ? {...p, ...derived[i]} : p)
        : targetNode.data.outputPorts;

    return nodes.map(n =>
        n.id === targetNode.id
            ? {...n, data: Object.assign(new Block({...n.data, inputPorts: updatedInputs, outputPorts: updatedOutputs}), n.data, {inputPorts: updatedInputs, outputPorts: updatedOutputs})}
            : n
    );
};
