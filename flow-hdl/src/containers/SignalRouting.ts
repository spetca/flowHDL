import {Block} from "./Block.ts";
import type {TBlockId} from "../types/TBlockId.ts";

const makePort = (name: string, complex = false, lanes = 1) => ({
    name, description: name, widthValue: 16, signed: true,
    dataType: complex ? "complex" as const : "int" as const, fractionBits: 0, parallelization: lanes,
});

class SignalRouting extends Block {
    constructor(id: TBlockId, name: string, inputs: number, outputs: number) {
        const pack = id === "lanePack", unpack = id === "laneUnpack";
        super({
            id, name, description: "Lossless signal wiring; preserves component width and fractional bits.",
            type: "defaultNode", icon: pack ? "\\parallel" : unpack ? "\\shortparallel" : "\\mathbb{C}",
            combinatorial: true,
            inputPorts: Array.from({length: inputs}, (_, i) => makePort(
                `din_${i}`, id === "complexToRealImag", unpack ? 2 : 1)),
            outputPorts: Array.from({length: outputs}, (_, i) => makePort(
                `dout_${i}`, id === "realImagToComplex", pack ? 2 : 1)),
            params: pack || unpack ? [{
                id: "count", name: pack ? "Inputs" : "Outputs", description: "Number of ordered lane groups",
                value: 2, min: 2, max: 32,
            }] : [],
        });
    }
}

export class RealImagToComplex extends SignalRouting {
    constructor() { super("realImagToComplex", "Real/Imag to Complex", 2, 1); }
}
export class ComplexToRealImag extends SignalRouting {
    constructor() { super("complexToRealImag", "Complex to Real/Imag", 1, 2); }
}
export class LanePack extends SignalRouting {
    constructor() { super("lanePack", "Lane Mux (Pack)", 2, 1); }
}
export class LaneUnpack extends SignalRouting {
    constructor() { super("laneUnpack", "Lane Demux (Unpack)", 1, 2); }
}
