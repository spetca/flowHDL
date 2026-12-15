/** Numeric encoding of one real-valued scalar component. */
export type ScalarType =
    | {kind: "bool"}
    | {kind: "integer"; signed: boolean; width: number}
    | {kind: "fixed"; signed: boolean; width: number; fractionWidth: number}
    | {kind: "float"; format: "binary16" | "binary32" | "binary64"};

/**
 * Logical value type used by the design graph.
 *
 * Complexity and shape are deliberately independent from scalar encoding:
 * a complex vector of fixed-point components is one logical signal type.
 */
export type SignalType = {
    scalar: ScalarType;
    complexity: "real" | "complex";
    /** [] is scalar, [N] is a vector, and [R, C] is a matrix. */
    shape: number[];
};

/** Timing is not part of mathematical value shape. */
export type SignalTiming = {
    samplesPerCycle: number;
    samplePeriod?: {numerator: number; denominator: number};
    latency?: number;
    initiationInterval?: number;
    clockDomain?: string;
};

export type SignalDescriptor = {
    type: SignalType;
    timing: SignalTiming;
};
