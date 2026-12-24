import type { IPort } from "../interfaces/IPort.ts";
import type { TParam } from "../types/TBlockProps.ts";
import {signalDescriptorFromLegacyPort} from './SignalType.ts';
import {isRAM, ramInputPorts} from './MemoryConfiguration.ts';

// Create a plain IPort-compatible object (id === name, matching Port class behavior)
const dp = (i: number, existing?: IPort): IPort =>
    existing ?? {
        id: `din_${i}`, name: `din_${i}`, description: `Input ${i}`,
        minWidth: 1, maxWidth: 512, widthValue: 16, signed: true, parallelization: 1,
    };

const concatPort = (i: number, existing?: IPort): IPort =>
    existing ?? {
        id: `din_${i}`, name: `din_${i}`,
        description: i === 0 ? "MSB input" : `Input ${i}`,
        minWidth: 1, maxWidth: 256, widthValue: 16, signed: false, parallelization: 1,
    };

const SEL_PORT: IPort = {
    id: "sel", name: "sel", description: "Select index",
    minWidth: 1, maxWidth: 8, widthValue: 2, signed: false, parallelization: 1,
};

const ENABLE_PORT: IPort = {
    id: "enable", name: "enable",
    description: "Clock enable; low holds every delay stage",
    minWidth: 1, maxWidth: 1, widthValue: 1, signed: false, parallelization: 1,
};

const RESET_PORT: IPort = {
    id: "reset", name: "reset",
    description: "Synchronous active-high local reset",
    minWidth: 1, maxWidth: 1, widthValue: 1, signed: false, parallelization: 1,
};

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/**
 * Called from BlockHooks when a param changes.
 * Returns updated inputPorts / outputPorts for blocks that have dynamic port lists,
 * or null if the block has no dynamic ports.
 */
export const rebuildPorts = (
    blockId: string,
    params: TParam[],
    currentInputPorts: IPort[],
    currentOutputPorts: IPort[],
): { inputPorts?: IPort[]; outputPorts?: IPort[] } | null => {
    if (isRAM(blockId)) return {inputPorts: ramInputPorts(blockId, params, currentInputPorts)};
    const numInputs = params.find(p => p.id === "numInputs")?.value as number | undefined;

    switch (blockId) {
        case "lanePack":
        case "laneUnpack": {
            const count = clamp(Number(params.find(p => p.id === "count")?.value ?? 2), 2, 32);
            const packing = blockId === "lanePack";
            const current = packing ? currentInputPorts : currentOutputPorts;
            const ports = Array.from({length: count}, (_, i) => {
                const id = `${packing ? "din" : "dout"}_${i}`;
                return current.find(port => port.id === id) ?? {...dp(i), id, name: id};
            });
            return packing ? {inputPorts: ports} : {outputPorts: ports};
        }
        case "delay":
        case "accumulator": {
            const useClockEnable = params.find(p => p.id === "useClockEnable")?.value === true;
            const useLocalReset = params.find(p => p.id === "useLocalReset")?.value === true;
            const dataInput = currentInputPorts.find(p => p.id === "din_0") ?? dp(0);
            return {
                inputPorts: [
                    dataInput,
                    ...(useClockEnable ? [currentInputPorts.find(p => p.id === "enable") ?? ENABLE_PORT] : []),
                    ...(useLocalReset ? [currentInputPorts.find(p => p.id === "reset") ?? RESET_PORT] : []),
                ],
            };
        }

        case "fir": {
            const useClockEnable = params.find(p => p.id === "useClockEnable")?.value === true;
            const useLocalReset = params.find(p => p.id === "useLocalReset")?.value === true;
            const dataInput = currentInputPorts.find(p => p.id === "din_0") ?? dp(0);
            return {inputPorts: [
                dataInput,
                ...(useClockEnable ? [currentInputPorts.find(p => p.id === "enable") ?? ENABLE_PORT] : []),
                ...(useLocalReset ? [currentInputPorts.find(p => p.id === "reset") ?? RESET_PORT] : []),
            ]};
        }

        case "muxN":
        case "multiportSwitch": {
            if (numInputs === undefined) return null;
            const n = clamp(numInputs, 2, 16);
            const sel = {...(currentInputPorts.find(p => p.id === "sel") ?? SEL_PORT),
                widthValue: Math.ceil(Math.log2(n)), signed: false, dataType: "int" as const,
                parallelization: 1, fractionBits: 0};
            return {
                inputPorts: [
                    {...sel, signal: signalDescriptorFromLegacyPort(sel)},
                    ...Array.from({ length: n }, (_, i) =>
                        dp(i, currentInputPorts.find(p => p.id === `din_${i}`))),
                ],
            };
        }

        case "bitConcat": {
            if (numInputs === undefined) return null;
            const n = clamp(numInputs, 2, 16);
            return {
                inputPorts: Array.from({ length: n }, (_, i) =>
                    concatPort(i, currentInputPorts.find(p => p.id === `din_${i}`))),
            };
        }

        case "bitSlice": {
            const hi = clamp((params.find(p => p.id === "hi")?.value as number) ?? 7, 0, 511);
            const lo = clamp((params.find(p => p.id === "lo")?.value as number) ?? 0, 0, 511);
            const w = Math.max(1, hi - lo + 1);
            return {
                outputPorts: [{ ...currentOutputPorts[0], widthValue: w, signed: false }],
            };
        }

        case "nco": {
            const width = clamp(Number(params.find(p => p.id === "output_width")?.value ?? 16), 4, 32);
            return {outputPorts: currentOutputPorts.map(port => {
                const next = {...port, widthValue: width};
                return {...next, signal: signalDescriptorFromLegacyPort(next)};
            })};
        }

        default:
            return null;
    }
};
