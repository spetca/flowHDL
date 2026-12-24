/** Numeric encoding of one real-valued scalar component. */
export type ScalarType =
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
    /** [] is scalar. The compiler does not support vectors or matrices yet. */
    shape: number[];
};

/** The only statement of a port's format. The compiler's signals.py defines the same layout. */
export type SignalDescriptor = {
    type: SignalType;
    timing: {samplesPerCycle: number};
};
