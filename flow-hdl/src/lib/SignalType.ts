import type {IPort, PortFormat} from "../interfaces/IPort.ts";
import type {ScalarType, SignalDescriptor, SignalType} from "../interfaces/SignalType.ts";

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

const FLOAT_WIDTHS = {binary16: 16, binary32: 32, binary64: 64} as const;

const floatFormat = (width: number): keyof typeof FLOAT_WIDTHS => {
    const format = (Object.keys(FLOAT_WIDTHS) as (keyof typeof FLOAT_WIDTHS)[]).find(name => FLOAT_WIDTHS[name] === width);
    if (!format) throw new Error(`Floating-point width must be 16, 32, or 64; received ${width}`);
    return format;
};

/** Build a descriptor. Equal formats always give equal descriptors. Parallelization means samples per clock, not a vector. */
export const signalOf = ({widthValue, signed, parallelization = 1, dataType = "int", fractionBits = 0}:
    Pick<PortFormat, "widthValue" | "signed"> & Partial<PortFormat>): SignalDescriptor => {
    assertPositiveInteger(parallelization, "samplesPerCycle");
    let scalar: ScalarType;
    if (dataType === "float") {
        scalar = {kind: "float", format: floatFormat(widthValue)};
    } else if (dataType === "fixed" || (dataType === "complex" && fractionBits !== 0)) {
        scalar = {kind: "fixed", signed, width: widthValue, fractionWidth: fractionBits};
    } else {
        scalar = {kind: "integer", signed, width: widthValue};
    }
    return {
        type: validateSignalType({scalar, complexity: dataType === "complex" ? "complex" : "real", shape: []}),
        timing: {samplesPerCycle: parallelization},
    };
};

/** Read a descriptor. A format that the editor cannot show fails explicitly instead of being flattened silently. */
export const signalFormat = ({type, timing}: SignalDescriptor): PortFormat => {
    if (!type?.scalar || !Array.isArray(type.shape) || !timing) {
        throw new Error("A signal descriptor requires a type with a scalar and shape, and a timing");
    }
    if (type.scalar.kind !== "float" && typeof type.scalar.signed !== "boolean") {
        throw new Error("A signal descriptor requires signed to be true or false");
    }
    validateSignalType(type);
    if (type.shape.length > 0) throw new Error("Vector and matrix signals are not supported");
    assertPositiveInteger(timing.samplesPerCycle, "samplesPerCycle");
    const parallelization = timing.samplesPerCycle, complex = type.complexity === "complex";
    switch (type.scalar.kind) {
        case "integer":
            return {dataType: complex ? "complex" : "int", widthValue: type.scalar.width, signed: type.scalar.signed,
                fractionBits: 0, parallelization};
        case "fixed":
            return {dataType: complex ? "complex" : "fixed", widthValue: type.scalar.width, signed: type.scalar.signed,
                fractionBits: type.scalar.fractionWidth, parallelization};
        case "float":
            if (complex) throw new Error("Complex floating-point signals are not supported");
            return {dataType: "float", widthValue: FLOAT_WIDTHS[type.scalar.format], signed: true, fractionBits: 0, parallelization};
        default:
            throw new Error(`Unsupported signal kind: ${String((type.scalar as {kind?: unknown}).kind)}`);
    }
};

const ENTRIES = {
    integer: ["kind", "width", "signed"], fixed: ["kind", "width", "signed", "fractionWidth"], float: ["kind", "format"],
} as const;

/** Check a descriptor from a file. The compiler rejects the same entries (signals.py), so none may be dropped silently. */
export const checkedDescriptor = (value: unknown): SignalDescriptor => {
    const entries = (item: unknown, allowed: readonly string[], name: string): void => {
        if (typeof item !== "object" || item === null || Array.isArray(item)) throw new Error(`A signal descriptor requires a ${name} object`);
        const unknown = Object.keys(item).find(key => !allowed.includes(key));
        if (unknown !== undefined) throw new Error(`Unsupported entry '${unknown}' in the ${name} of a signal descriptor`);
    };
    const signal = value as SignalDescriptor;
    entries(signal, ["type", "timing"], "signal");
    entries(signal.type, ["scalar", "complexity", "shape"], "type");
    entries(signal.timing, ["samplesPerCycle"], "timing");
    const kind = signal.type.scalar?.kind;
    if (!Object.hasOwn(ENTRIES, kind)) throw new Error(`Signal kind must be integer, fixed or float, not ${JSON.stringify(kind)}`);
    entries(signal.type.scalar, ENTRIES[kind], "scalar");
    if (!["real", "complex"].includes(signal.type.complexity)) throw new Error("Signal complexity must be real or complex");
    signalFormat(signal);
    return signal;
};

export const portFormat = (port: Pick<IPort, "signal">): PortFormat => signalFormat(port.signal);

export const withFormat = <T extends Pick<IPort, "signal">>(port: T, changes: Partial<PortFormat>): T =>
    ({...port, signal: signalOf({...portFormat(port), ...changes})});

export const sameSignal = (a: SignalDescriptor, b: SignalDescriptor): boolean => {
    const left = signalFormat(a), right = signalFormat(b);
    return (Object.keys(left) as (keyof PortFormat)[]).every(key => left[key] === right[key]);
};
