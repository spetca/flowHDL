import {Block} from "./Block.ts";

export class BitShiftRight extends Block {
    constructor() {
        super({
            id: "bitShiftRight",
            name: "bit_shift_right",
            type: "defaultNode",
            description: "Right shift: dout_0 = din_0 >> amount (logical or arithmetic)",
            icon: ">>",
            combinatorial: true,
            inputPorts: [
                {name: "din_0", description: "Input signal", minWidth: 1, maxWidth: 512, widthValue: 16, signed: true, parallelization: 1},
            ],
            outputPorts: [
                {name: "dout_0", description: "Shifted output", minWidth: 1, maxWidth: 512, widthValue: 16, signed: true, parallelization: 1},
            ],
            params: [
                {id: "amount", name: "Shift Amount", description: "Number of bits to shift right", value: 1, min: 0, max: 511},
                {id: "arithmetic", name: "Arithmetic", description: "Sign-extending arithmetic shift (vs logical)", value: false},
            ],
        });
    }
}
