import type {IPortEditable, TDataType} from "../interfaces/IPort.ts";
import type {
    ScalarType,
    SignalDescriptor,
    SignalTiming,
    SignalType,
} from "../interfaces/SignalType.ts";

export type LegacyPortType = Pick<
    IPortEditable,
    "widthValue" | "signed" | "parallelization" | "dataType" | "fractionBits"
>;

const assertPositiveInteger = (value: number, field: string): void => {
    if (!Number.isInteger(value) || value < 1) {
        throw new Error(`${field} must be a positive integer; received ${value}`);
    }
};

export const validateSignalType = (type: SignalType): SignalType => {
    for (const [index, dimension] of type.shape.entries()) {
        assertPositiveInteger(dimension, `shape[${index}]`);
    }

    if (type.scalar.kind === "integer" || type.scalar.kind === "fixed") {
        assertPositiveInteger(type.scalar.width, "width");
    }
    if (type.scalar.kind === "fixed") {
        if (!Number.isInteger(type.scalar.fractionWidth)) {
            throw new Error(`fractionWidth must be an integer; received ${type.scalar.fractionWidth}`);
        }
    }

    return type;
};

const floatFormat = (width: number): "binary16" | "binary32" | "binary64" => {
    if (width === 16) return "binary16";
    if (width === 32) return "binary32";
    if (width === 64) return "binary64";
    throw new Error(`Legacy floating-point width must be 16, 32, or 64; received ${width}`);
};

const floatWidth = (format: "binary16" | "binary32" | "binary64"): number =>
    ({binary16: 16, binary32: 32, binary64: 64})[format];

/**
 * Interpret today's port fields without changing their meaning.
 * Legacy parallelization means samples per cycle; it does not imply vector shape.
 */
export const signalDescriptorFromLegacyPort = (port: LegacyPortType): SignalDescriptor => {
    const dataType = port.dataType ?? "int";
    const fractionWidth = port.fractionBits ?? 0;
    const samplesPerCycle = port.parallelization ?? 1;
    assertPositiveInteger(samplesPerCycle, "samplesPerCycle");

    let scalar: ScalarType;
    if (dataType === "float") {
        scalar = {kind: "float", format: floatFormat(port.widthValue)};
    } else if (dataType === "fixed" || (dataType === "complex" && fractionWidth !== 0)) {
        scalar = {
            kind: "fixed",
            signed: port.signed,
            width: port.widthValue,
            fractionWidth,
        };
    } else {
        scalar = {kind: "integer", signed: port.signed, width: port.widthValue};
    }

    return {
        type: validateSignalType({
            scalar,
            complexity: dataType === "complex" ? "complex" : "real",
            shape: [],
        }),
        timing: {samplesPerCycle},
    };
};

/**
 * Encode a canonical descriptor into the current project/IR fields.
 * Unsupported new semantics fail explicitly instead of being flattened silently.
 */
export const legacyPortFieldsFromSignalDescriptor = (
    descriptor: SignalDescriptor,
): Required<LegacyPortType> => {
    const {type, timing} = descriptor;
    validateSignalType(type);

    if (type.shape.length > 0) {
        throw new Error("Legacy ports cannot represent vector or matrix shape");
    }
    assertPositiveInteger(timing.samplesPerCycle, "samplesPerCycle");

    let dataType: TDataType;
    let widthValue: number;
    let signed: boolean;
    let fractionBits: number;

    switch (type.scalar.kind) {
        case "bool":
            dataType = "int";
            widthValue = 1;
            signed = false;
            fractionBits = 0;
            break;
        case "integer":
            dataType = type.complexity === "complex" ? "complex" : "int";
            widthValue = type.scalar.width;
            signed = type.scalar.signed;
            fractionBits = 0;
            break;
        case "fixed":
            dataType = type.complexity === "complex" ? "complex" : "fixed";
            widthValue = type.scalar.width;
            signed = type.scalar.signed;
            fractionBits = type.scalar.fractionWidth;
            break;
        case "float":
            if (type.complexity === "complex") {
                throw new Error("Legacy ports cannot represent complex floating-point values");
            }
            dataType = "float";
            widthValue = floatWidth(type.scalar.format);
            signed = true;
            fractionBits = 0;
            break;
    }

    return {
        dataType,
        widthValue,
        signed,
        fractionBits,
        parallelization: timing.samplesPerCycle,
    };
};

export const defaultSignalTiming = (): SignalTiming => ({samplesPerCycle: 1});
