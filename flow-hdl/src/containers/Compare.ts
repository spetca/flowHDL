import {Block} from "./Block.ts";

export class Compare extends Block {
    constructor() {
        super({
            id: "compare",
            name: "compare",
            type: "defaultNode",
            description: "Numeric comparison: dout_0 = 1 when din_0 <operation> din_1 (values, not bit patterns)",
            icon: "?=",
            combinatorial: true,
            inputPorts: [
                {name: "din_0", description: "Left operand", minWidth: 1, maxWidth: 512, widthValue: 16, signed: true, parallelization: 1},
                {name: "din_1", description: "Right operand", minWidth: 1, maxWidth: 512, widthValue: 16, signed: true, parallelization: 1},
            ],
            outputPorts: [
                {
                    name: "dout_0", description: "One when the comparison holds", minWidth: 1, maxWidth: 1,
                    widthValue: 1, signed: false, parallelization: 1, dataType: "int", fractionBits: 0,
                },
            ],
            params: [
                {id: "operation", name: "Operation", description: "eq | ne | lt | le | gt | ge", value: "eq"},
            ],
        });
    }
}
