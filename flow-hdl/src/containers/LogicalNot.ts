import {Block} from "./Block.ts";

export class LogicalNot extends Block {
    constructor() {
        super({
            id: "logicalNot",
            name: "logical_not",
            type: "defaultNode",
            description: "Bitwise NOT: dout_0 = ~din_0",
            icon: "~",
            combinatorial: true,
            inputPorts: [
                {name: "din_0", description: "Input signal", minWidth: 1, maxWidth: 512, widthValue: 16, signed: true, parallelization: 1},
            ],
            outputPorts: [
                {name: "dout_0", description: "Inverted output", minWidth: 1, maxWidth: 512, widthValue: 16, signed: true, parallelization: 1},
            ],
            params: [],
        });
    }
}
