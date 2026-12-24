import type {SignalDescriptor} from "./SignalType.ts";

export type TDataType = "int" | "fixed" | "float" | "complex";

/** A signal descriptor as separate values, for display and editing. Never stored: read it with portFormat(). */
export interface PortFormat {
    widthValue: number
    signed: boolean
    parallelization: number
    dataType: TDataType    // "int" | "fixed" (Q format) | "float" (IEEE) | "complex" (of int or fixed)
    fractionBits: number   // Q(w-f).f notation
}

export interface IPort {
    boundaryRef?: {nodeId: string; portId: string}
    id: string
    name: string
    description: string
    signal: SignalDescriptor

    minWidth: number
    maxWidth: number
}
