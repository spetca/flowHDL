import type {TPortProps} from "../types/TPortProps.ts";
import type {IPort, TDataType} from "../interfaces/IPort.ts";
import type {SignalDescriptor} from "../interfaces/SignalType.ts";
import {signalDescriptorFromLegacyPort} from "../lib/SignalType.ts";

export class Port implements IPort {
    boundaryRef?: {nodeId: string; portId: string}
    minWidth: number
    maxWidth: number
    widthValue: number

    signed: boolean
    parallelization: number
    dataType: TDataType
    fractionBits: number
    signal: SignalDescriptor

    id: string
    name: string
    description: string

    constructor({
        id,
        boundaryRef,
        minWidth = 1,
        maxWidth = 512,
        widthValue,
        signed,
        parallelization = 1,
        dataType = "int",
        fractionBits = 0,
        signal,
        name,
        description,
    }: TPortProps) {
        this.id = id ?? name;
        this.boundaryRef = boundaryRef ? {...boundaryRef} : undefined;
        this.name = name;
        this.description = description;

        this.minWidth = minWidth
        this.maxWidth = maxWidth;
        this.widthValue = widthValue;

        this.signed = signed;
        this.parallelization = parallelization;
        this.dataType = dataType;
        this.fractionBits = fractionBits;
        this.signal = signal ?? signalDescriptorFromLegacyPort({
            widthValue,
            signed,
            parallelization,
            dataType,
            fractionBits,
        });
    }
}
