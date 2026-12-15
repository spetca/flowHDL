import {Block} from "./Block.ts";

export class Negate extends Block {
    constructor() {
        super({
            id: "negate",
            name: "negate",
            type: "defaultNode",
            description: "Arithmetic negation: dout_0 = -din_0 (output is 1 bit wider than input)",
            icon: "−x",
            combinatorial: true,
            inputPorts: [
                {name: "din_0", description: "Input signal", minWidth: 1, maxWidth: 511, widthValue: 16, signed: true, parallelization: 1},
            ],
            outputPorts: [
                {name: "dout_0", description: "Negated output (width = input + 1)", minWidth: 2, maxWidth: 512, widthValue: 17, signed: true, parallelization: 1},
            ],
            params: [],
        });
    }
}
