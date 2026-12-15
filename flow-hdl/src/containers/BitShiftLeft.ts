import {Block} from "./Block.ts";

export class BitShiftLeft extends Block {
    constructor() {
        super({
            id: "bitShiftLeft",
            name: "bit_shift_left",
            type: "defaultNode",
            description: "Logical left shift: dout_0 = din_0 << amount",
            icon: "<<",
            combinatorial: true,
            inputPorts: [
                {name: "din_0", description: "Input signal", minWidth: 1, maxWidth: 512, widthValue: 16, signed: true, parallelization: 1},
            ],
            outputPorts: [
                {name: "dout_0", description: "Shifted output", minWidth: 1, maxWidth: 512, widthValue: 16, signed: true, parallelization: 1},
            ],
            params: [
                {id: "amount", name: "Shift Amount", description: "Number of bits to shift left", value: 1, min: 0, max: 511},
            ],
        });
    }
}
