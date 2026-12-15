import {Block} from "./Block.ts";

export class LogicalAnd extends Block {
    constructor() {
        super({
            id: "logicalAnd",
            name: "logical_and",
            type: "defaultNode",
            description: "Bitwise AND: dout_0 = din_0 & din_1",
            icon: "\\&",
            combinatorial: true,
            inputPorts: [
                {name: "din_0", description: "First operand", minWidth: 1, maxWidth: 512, widthValue: 16, signed: true, parallelization: 1},
                {name: "din_1", description: "Second operand", minWidth: 1, maxWidth: 512, widthValue: 16, signed: true, parallelization: 1},
            ],
            outputPorts: [
                {name: "dout_0", description: "Bitwise AND result", minWidth: 1, maxWidth: 512, widthValue: 16, signed: true, parallelization: 1},
            ],
            params: [],
        });
    }
}
