import type { TDataType } from "../interfaces/IPort.ts";
import type { SignalDescriptor } from "../interfaces/SignalType.ts";

export type TPortProps = {
    boundaryRef?: {nodeId: string; portId: string}
    id?: string
    minWidth?: number
    maxWidth?: number
    widthValue: number

    signed: boolean
    parallelization?: number
    dataType?: TDataType
    fractionBits?: number
    signal?: SignalDescriptor

    name: string
    description: string
}
