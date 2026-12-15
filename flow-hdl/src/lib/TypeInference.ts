import type {ScalarType, SignalDescriptor} from "../interfaces/SignalType.ts";
import {validateSignalType} from "./SignalType.ts";

type NumericShape = {signed: boolean; width: number; fractionWidth: number; fixed: boolean};

const numericShape = (scalar: ScalarType): NumericShape => {
    switch (scalar.kind) {
        case "bool": return {signed: false, width: 1, fractionWidth: 0, fixed: false};
        case "integer": return {...scalar, fractionWidth: 0, fixed: false};
        case "fixed": return {...scalar, fixed: true};
        case "float": throw new Error("Floating-point inference is not supported yet");
    }
};

const assertCompatibleFlow = (a: SignalDescriptor, b: SignalDescriptor): void => {
    if (JSON.stringify(a.type.shape) !== JSON.stringify(b.type.shape)) {
        throw new Error(`Signal shape mismatch: [${a.type.shape}] != [${b.type.shape}]`);
    }
    if (a.timing.samplesPerCycle !== b.timing.samplesPerCycle) {
        throw new Error(`Samples-per-cycle mismatch: ${a.timing.samplesPerCycle} != ${b.timing.samplesPerCycle}`);
    }
};

const resultDescriptor = (
    a: SignalDescriptor,
    b: SignalDescriptor,
    scalar: ScalarType,
): SignalDescriptor => ({
    type: validateSignalType({
        scalar,
        complexity: a.type.complexity === "complex" || b.type.complexity === "complex" ? "complex" : "real",
        shape: [...a.type.shape],
    }),
    timing: {...a.timing},
});

export const inferAdd = (a: SignalDescriptor, b: SignalDescriptor): SignalDescriptor => {
    assertCompatibleFlow(a, b);
    const left = numericShape(a.type.scalar);
    const right = numericShape(b.type.scalar);
    const signed = left.signed || right.signed;
    const fractionWidth = Math.max(left.fractionWidth, right.fractionWidth);
    const leftBits = left.width - left.fractionWidth + (signed && !left.signed ? 1 : 0);
    const rightBits = right.width - right.fractionWidth + (signed && !right.signed ? 1 : 0);
    const width = fractionWidth + Math.max(leftBits, rightBits) + 1;
    const fixed = left.fixed || right.fixed || fractionWidth !== 0;
    const scalar: ScalarType = fixed
        ? {kind: "fixed", signed, width, fractionWidth}
        : {kind: "integer", signed, width};
    return resultDescriptor(a, b, scalar);
};

export const inferMultiply = (a: SignalDescriptor, b: SignalDescriptor): SignalDescriptor => {
    assertCompatibleFlow(a, b);
    const left = numericShape(a.type.scalar);
    const right = numericShape(b.type.scalar);
    const isComplexProduct = a.type.complexity === "complex" && b.type.complexity === "complex";
    const productSigned = left.signed || right.signed;
    const signed = isComplexProduct || productSigned;
    const fractionWidth = left.fractionWidth + right.fractionWidth;
    let width = left.width + right.width;
    if (isComplexProduct) width += productSigned ? 1 : 2;
    const fixed = left.fixed || right.fixed || fractionWidth !== 0;
    const scalar: ScalarType = fixed
        ? {kind: "fixed", signed, width, fractionWidth}
        : {kind: "integer", signed, width};
    return resultDescriptor(a, b, scalar);
};

export const inferBinaryArithmetic = (
    operation: "add" | "multiply",
    a: SignalDescriptor,
    b: SignalDescriptor,
): SignalDescriptor => operation === "add" ? inferAdd(a, b) : inferMultiply(a, b);
