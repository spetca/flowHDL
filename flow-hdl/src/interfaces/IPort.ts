import type {SignalDescriptor} from "./SignalType.ts";

export type TDataType = "int" | "fixed" | "float" | "complex";

export interface IPortEditable {
    widthValue: number
    signed: boolean
    parallelization: number
    dataType?: TDataType    // "int" | "fixed" (Q format) | "float" (IEEE), default "int"
    fractionBits?: number   // for dataType="fixed": Q(w-f).f notation, default 0
    /** Canonical v2 representation. Legacy scalar fields remain during migration. */
    signal?: SignalDescriptor
}

export interface IPort extends IPortEditable {
    boundaryRef?: {nodeId: string; portId: string}
    id: string
    name: string
    description: string

    minWidth: number
    maxWidth: number
}
