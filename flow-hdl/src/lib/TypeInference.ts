import type {ScalarType, SignalDescriptor, SignalType} from "../interfaces/SignalType.ts";
import {validateSignalType} from "./SignalType.ts";

/**
 * The type rules of the compiler's type_inference.py, for immediate feedback while drawing.
 * scripts/test_type_rules.py compares both. Change them together.
 */

/** How far a designer may choose another output format. Lanes and complexity always follow. */
export type Freedom =
    | "exact"      // The same format.
    | "signed"     // The same format, or the signed one of the same width.
    | "holds"      // Any format that holds every value unchanged.
    | "bits"       // Any format with at least as many bits.
    | "scale"      // Any width. The binary point is fixed, and the sign if needed.
    | "declared";  // The block converts to whatever format is declared.
export type OutputType = {signal: SignalDescriptor; freedom: Freedom};
export class TypeInferenceError extends Error {}

type Numeric = {signed: boolean; width: number; fraction: number; fixed: boolean};

const numeric = (scalar: ScalarType): Numeric => {
    switch (scalar.kind) {
        case "integer": return {signed: scalar.signed, width: scalar.width, fraction: 0, fixed: false};
        case "fixed": return {signed: scalar.signed, width: scalar.width, fraction: scalar.fractionWidth, fixed: true};
        case "float": throw new TypeInferenceError("Floating-point inference is not supported yet");
    }
};

const retyped = (like: SignalDescriptor, type: Partial<SignalType>, lanes = like.timing.samplesPerCycle): SignalDescriptor => ({
    type: validateSignalType({...like.type, ...type}),
    timing: {...like.timing, samplesPerCycle: lanes},
});

const formatted = (like: SignalDescriptor, {signed, width, fraction = 0, fixed = false}: Partial<Numeric> & Pick<Numeric, "signed" | "width">,
    complexity = like.type.complexity): SignalDescriptor => retyped(like, {complexity, scalar: fixed || fraction
    ? {kind: "fixed", signed, width, fractionWidth: fraction} : {kind: "integer", signed, width}});

const require = (condition: boolean, message: string): void => {
    if (!condition) throw new TypeInferenceError(message);
};
const sameLanes = (inputs: SignalDescriptor[]): void => {
    for (const {type, timing} of inputs.slice(1)) {
        require(String(type.shape) === String(inputs[0].type.shape), `Signal shape mismatch: [${inputs[0].type.shape}] != [${type.shape}]`);
        require(timing.samplesPerCycle === inputs[0].timing.samplesPerCycle,
            `Samples-per-cycle mismatch: ${inputs[0].timing.samplesPerCycle} != ${timing.samplesPerCycle}`);
    }
};
const eitherComplex = (a: SignalDescriptor, b: SignalDescriptor) =>
    a.type.complexity === "complex" || b.type.complexity === "complex" ? "complex" : "real";

export const inferAdd = (a: SignalDescriptor, b: SignalDescriptor): SignalDescriptor => {
    sameLanes([a, b]);
    const sides = [numeric(a.type.scalar), numeric(b.type.scalar)];
    const signed = sides.some(side => side.signed);
    const fraction = Math.max(...sides.map(side => side.fraction));
    const integerBits = Math.max(...sides.map(side => side.width - side.fraction + Number(signed && !side.signed)));
    return formatted(a, {signed, width: fraction + integerBits + 1, fraction, fixed: sides.some(side => side.fixed)}, eitherComplex(a, b));
};

export const inferMultiply = (a: SignalDescriptor, b: SignalDescriptor): SignalDescriptor => {
    sameLanes([a, b]);
    const [left, right] = [numeric(a.type.scalar), numeric(b.type.scalar)];
    const complexProduct = a.type.complexity === "complex" && b.type.complexity === "complex";
    const signed = left.signed || right.signed;
    // A complex product adds or subtracts two products. Unsigned ones also need a sign bit.
    const growth = complexProduct ? (signed ? 1 : 2) : 0;
    return formatted(a, {signed: complexProduct || signed, width: left.width + right.width + growth,
        fraction: left.fraction + right.fraction, fixed: left.fixed || right.fixed}, eitherComplex(a, b));
};

/**
 * One type per output, or undefined if the designer alone decides them. `inputs` are the data inputs in port
 * order, `declared` the current outputs and `factors` the constants that multiply the input.
 */
export function inferOutputs(rule: string, values: Record<string, unknown>, inputs: SignalDescriptor[],
    declared: SignalDescriptor[], factors: number[] = []): OutputType[] | undefined {
    if (rule === "nco") return declared.map(signal => ({freedom: "holds",
        signal: {...formatted(signal, {signed: true, width: Number(values.output_width)}, "real"), timing: {...signal.timing, samplesPerCycle: 1}}}));
    if (!inputs.length || ["boundary_source", "boundary_sink", "declared_output", "declared_ports", "rom", "sink",
        "subsystem_boundary", "unsupported"].includes(rule)) return undefined;

    const first = inputs[0];
    const every = (signal: SignalDescriptor, freedom: Freedom): OutputType[] => declared.map(() => ({signal, freedom}));
    const one = (signal: SignalDescriptor, freedom: Freedom): OutputType[] => [{signal, freedom}];
    switch (rule) {
        case "binary_add": return one(inferAdd(first, inputs[1]), "exact");
        // A difference of unsigned values wraps if it is negative. The same bits, read as signed, hold all of them.
        case "binary_subtract": return one(inferAdd(first, inputs[1]), "signed");
        case "binary_multiply": return one(inferMultiply(first, inputs[1]), "exact");
        case "preserve": return one(first, "exact");
        case "ram": return every(inputs[1], "exact");
        case "trueDualRAM": return [...one(inputs[1], "exact"), ...one(inputs[1], "exact"),
            ...one(formatted(inputs[1], {signed: false, width: 1}, "real"), "exact")];
        case "realImagToComplex":
        case "lanePack":
            require(inputs.every(({type}) => type.complexity === first.type.complexity && String(type.shape) === String(first.type.shape)
                && JSON.stringify(numeric(type.scalar)) === JSON.stringify(numeric(first.type.scalar))),
            "All inputs need the same component format and complexity");
            if (rule === "lanePack") return one(retyped(first, {}, inputs.reduce((sum, item) => sum + item.timing.samplesPerCycle, 0)), "exact");
            sameLanes(inputs);
            require(first.type.complexity === "real", "The real and imaginary parts must be real signals");
            return one(retyped(first, {complexity: "complex"}), "exact");
        case "complexToRealImag":
            require(first.type.complexity === "complex", "The input must be a complex signal");
            return every(retyped(first, {complexity: "real"}), "exact");
        case "laneUnpack": {
            const lanes = first.timing.samplesPerCycle;
            require(lanes % declared.length === 0, `${lanes} lanes cannot be split into ${declared.length} equal groups`);
            return every(retyped(first, {}, lanes / declared.length), "exact");
        }
    }

    sameLanes(inputs);
    require(inputs.every(({type}) => type.complexity === first.type.complexity), "Real and complex inputs cannot be mixed");
    const formats = inputs.map(({type}) => numeric(type.scalar));
    const source = formats[0];
    const signed = formats.some(item => item.signed);
    const sameScale = formats.every(item => item.fraction === source.fraction);
    const fixed = formats.some(item => item.fixed);
    switch (rule) {
        case "absolute": return one(formatted(first, {...source, signed: false,
            width: source.width + Number(first.type.complexity === "complex" && !source.signed)}, "real"), "exact");
        case "negate": return one(formatted(first, {...source, signed: true, width: source.width + 1}), "holds");
        case "mux":
        case "demux":
            require(sameScale, "The inputs have different fraction bits. Add a Quantize block to align their binary points");
            return every(formatted(first, {signed, fixed, fraction: source.fraction,
                width: Math.max(...formats.map(item => item.width + Number(signed && !item.signed)))}), "holds");
        case "bitwise_unary":
        case "bitwise_binary": return one(formatted(first, {signed, width: Math.max(...formats.map(item => item.width)),
            fraction: sameScale ? source.fraction : 0, fixed: sameScale && fixed}), "bits");
        case "concatenate": return one(formatted(first, {signed: false, width: formats.reduce((sum, item) => sum + item.width, 0)}), "bits");
        case "bit_slice": return one(formatted(first, {signed: false, width: Number(values.hi) - Number(values.lo) + 1}), "bits");
        case "compare": return one(formatted(first, {signed: false, width: 1}), "holds");
        case "integer_gain":
        case "accumulate":
        case "fir_declared_output": {
            const current = numeric(declared[0].type.scalar);
            const negative = factors.some(factor => factor < 0 || (factor !== 0 && source.signed));
            return one(formatted(first, {...source, signed: current.signed || negative,
                width: rule === "integer_gain" ? source.width : current.width}), "scale");
        }
        case "explicit_quantize": return [{signal: retyped(first, {scalar: declared[0].type.scalar}), freedom: "declared"},
            {signal: formatted(first, {signed: false, width: 1}, "real"), freedom: "holds"}];
    }
    throw new TypeInferenceError(`Unsupported inference rule: ${rule}`);
}

/** Whether a declared scalar format is within the freedom that the block allows. */
export function accepts(output: OutputType, declared: SignalDescriptor): boolean {
    const needed = numeric(output.signal.type.scalar), target = numeric(declared.type.scalar);
    const sign = target.signed || !needed.signed, fraction = target.fraction === needed.fraction;
    switch (output.freedom) {
        case "exact": return fraction && target.signed === needed.signed && target.width === needed.width;
        case "signed": return fraction && sign && target.width === needed.width;
        case "holds": return fraction && sign && target.width >= needed.width + Number(target.signed && !needed.signed);
        case "bits": return target.width >= needed.width;
        case "scale": return fraction && sign;
        case "declared": return true;
    }
}

/** The output format for a designer's choice, or undefined if the block no longer accepts it. */
export function withChoice(output: OutputType, declared: SignalDescriptor): ScalarType | undefined {
    const {scalar} = output.signal.type;
    // Here the choice is the sign. The width follows the inputs.
    if (output.freedom === "signed" && scalar.kind !== "float") return {...scalar, signed: true};
    return accepts(output, declared) ? declared.type.scalar : undefined;
}

export const sameFlow = (a: SignalDescriptor, b: SignalDescriptor): boolean => a.type.complexity === b.type.complexity
    && String(a.type.shape) === String(b.type.shape) && a.timing.samplesPerCycle === b.timing.samplesPerCycle;
