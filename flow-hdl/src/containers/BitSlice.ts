import {Block} from "./Block.ts";

// Default hi=7, lo=0 → 8-bit output
export class BitSlice extends Block {
    constructor() {
        super({
            id: "bitSlice",
            name: "bit_slice",
            type: "defaultNode",
            description: "Extract bit range: dout_0 = din_0[hi:lo] (unsigned, width = hi-lo+1)",
            icon: "[h:l]",
            combinatorial: true,
            inputPorts: [
                {name: "din_0", description: "Input signal", minWidth: 1, maxWidth: 512, widthValue: 16, signed: true, parallelization: 1},
            ],
            outputPorts: [
                {name: "dout_0", description: "Sliced bits (unsigned)", minWidth: 1, maxWidth: 512, widthValue: 8, signed: false, parallelization: 1},
            ],
            params: [
                {id: "hi", name: "Hi bit", description: "Most significant bit index (inclusive)", value: 7, min: 0, max: 511},
                {id: "lo", name: "Lo bit", description: "Least significant bit index (inclusive)", value: 0, min: 0, max: 511},
            ],
        });
    }
}
