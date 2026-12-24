import type {TPortProps} from "../types/TPortProps.ts";
import type {IPort} from "../interfaces/IPort.ts";
import type {SignalDescriptor} from "../interfaces/SignalType.ts";
import {signalOf} from "../lib/SignalType.ts";

export class Port implements IPort {
    boundaryRef?: {nodeId: string; portId: string}
    minWidth: number
    maxWidth: number
    signal: SignalDescriptor

    id: string
    name: string
    description: string

    constructor(props: TPortProps) {
        const {id, boundaryRef, minWidth = 1, maxWidth = 512, name, description} = props;
        this.id = id ?? name;
        this.boundaryRef = boundaryRef ? {...boundaryRef} : undefined;
        this.name = name;
        this.description = description;

        this.minWidth = minWidth
        this.maxWidth = maxWidth;
        this.signal = "signal" in props ? props.signal : signalOf(props);
    }
}
