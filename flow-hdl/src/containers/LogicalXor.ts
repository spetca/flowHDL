import {Block} from "./Block.ts";

export class LogicalXor extends Block {
    constructor() {
        super({
            id: "logicalXor",
            name: "logical_xor",
            type: "defaultNode",
            description: "Bitwise XOR: dout_0 = din_0 ^ din_1",
            icon: "\\oplus",
            combinatorial: true,
            inputPorts: [
                {name: "din_0", description: "First operand", minWidth: 1, maxWidth: 512, widthValue: 16, signed: true, parallelization: 1},
                {name: "din_1", description: "Second operand", minWidth: 1, maxWidth: 512, widthValue: 16, signed: true, parallelization: 1},
            ],
            outputPorts: [
                {name: "dout_0", description: "Bitwise XOR result", minWidth: 1, maxWidth: 512, widthValue: 16, signed: true, parallelization: 1},
            ],
            params: [],
        });
    }
}
