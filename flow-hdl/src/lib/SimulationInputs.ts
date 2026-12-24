import {portFormat} from "./SignalType.ts";
import type {Edge} from "reactflow";
import type {TReactFlowNode} from "../types/TReactFlowNode.ts";
import {sanitizeIdentifier} from "./SignalNames.ts";
import {parseStimulusVector, parseComplexStimulusVector} from "./StimulusVector.ts";

export type SimulationInput = {
    signalName: string;
    label: string;
    imaginarySignalName?: string;
    realSignalName?: string;
    fractionBits?: number;
    width: number;
    signed: boolean;
};

export const physicalInputNames = (input: SimulationInput): string[] => input.imaginarySignalName
    ? [input.realSignalName!, input.imaginarySignalName] : [input.signalName];

/** Logical stimulus fields expand to the backend's component-then-lane names. */
export function deriveSimulationInputs(nodes: TReactFlowNode[], edges: Edge[]): SimulationInput[] {
    return nodes.filter(node => node.data.id === "inPort").flatMap(node => node.data.outputPorts.flatMap(port => {
        const wire = edges.find(edge => edge.source === node.id && edge.sourceHandle === port.id && edge.data?.wireName)?.data?.wireName;
        const base = sanitizeIdentifier(wire || node.data.name || node.id);
        const {parallelization: lanes, fractionBits, widthValue: width, signed, dataType} = portFormat(port);
        return Array.from({length: lanes}, (_, lane) => {
            const suffix = lanes > 1 ? `_${lane}` : "";
            return {signalName: base + suffix, label: node.data.name + (lanes > 1 ? ` [lane ${lane}]` : ""),
                fractionBits, width, signed,
                ...(dataType === "complex" ? {realSignalName: base + "_re" + suffix, imaginarySignalName: base + "_im" + suffix} : {})};
        });
    }));
}

export function compileStimulus(inputs: SimulationInput[], fields: Record<string, string>, signalUnits = false) {
    const vectors: Record<string, number[]> = {};
    const errors: Record<string, string> = {};
    const lengths: Record<string, number> = {};
    for (const input of inputs) {
        const raw = fields[input.signalName] ?? "";
        const scale = signalUnits ? 2 ** (input.fractionBits ?? 0) : 1;
        if (input.imaginarySignalName) {
            const parsed = parseComplexStimulusVector(raw, scale, signalUnits);
            if (parsed.error) errors[input.signalName] = parsed.error;
            lengths[input.signalName] = parsed.real.length;
            if (parsed.real.length) {
                vectors[input.realSignalName!] = parsed.real;
                vectors[input.imaginarySignalName] = parsed.imaginary;
            }
        } else {
            const parsed = parseStimulusVector(raw, scale, signalUnits);
            if (parsed.error) errors[input.signalName] = parsed.error;
            lengths[input.signalName] = parsed.values.length;
            if (parsed.values.length) vectors[input.signalName] = parsed.values;
        }
        const limit = 2 ** (input.width - (input.signed ? 1 : 0));
        for (const name of physicalInputNames(input)) {
            const bad = vectors[name]?.findIndex(v => v < (input.signed ? -limit : 0) || v >= limit);
            if (bad >= 0) {
                errors[input.signalName] = `Sample ${bad + 1} does not fit ${input.signed ? "signed" : "unsigned"} ${input.width} bits.`;
            }
        }
    }
    return {vectors, errors, lengths};
}

/** The hardware batch runner holds each input after its last supplied sample. */
export function vectorLength(vectors:Record<string,number[]>) {
    return Object.values(vectors).reduce((length,values)=>Math.max(length,values.length),0);
}

export function sampleAt(values:number[]|undefined, index:number) {
    return values?.length ? values[Math.min(index,values.length-1)] : 0;
}

export function sampleText(input:SimulationInput,vectors:Record<string,number[]>,index:number) {
    const [real,imaginary] = physicalInputNames(input).map(name=>sampleAt(vectors[name],index));
    return imaginary===undefined ? String(real) : real+(imaginary<0 ? "" : "+")+imaginary+"j";
}
