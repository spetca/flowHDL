import {Block} from "./Block.ts";

export class Abs extends Block {
    constructor() {
        super({
            id: "abs",
            name: "abs",
            type: "defaultNode",
            description: "Real absolute value or complex magnitude sqrt(I²+Q²). Complex magnitude floors to the input fractional scale and returns unsigned W bits (signed components) or W+1 (unsigned). Combinational, no added clocks; wide magnitudes have a long logic path.",
            icon: "|x|",
            combinatorial: true,
            inputPorts: [
                {name: "din_0", description: "Input signal", minWidth: 1, maxWidth: 512, widthValue: 16, signed: true, parallelization: 1},
            ],
            outputPorts: [
                {name: "dout_0", description: "Absolute value (unsigned)", minWidth: 1, maxWidth: 512, widthValue: 16, signed: false, parallelization: 1},
            ],
            params: [],
        });
    }
}
