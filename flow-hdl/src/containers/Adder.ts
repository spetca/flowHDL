import {Block} from "./Block.ts";

export class Adder extends Block {
    constructor() {
        super({
            id: "adder",
            name: "adder",
            type: "defaultNode",
            description: "Adds two numbers",
            icon: "+",

            combinatorial: true,
            inputPorts: [
                {
                    name: 'din_0',
                    description: "First input operand",

                    // user editable
                    minWidth: 1,
                    maxWidth: 64,
                    widthValue: 16,
                    signed: true,
                    parallelization: 1
                }, {
                    name: 'din_1',
                    description: "Second input operand",

                    // user editable
                    minWidth: 1,
                    maxWidth: 64,
                    widthValue: 16,
                    signed: true,
                    parallelization: 1
                }
            ],
            outputPorts: [
                {
                    name: 'dout_0',
                    description: "Sum of inputs",

                    // user editable
                    minWidth: 1,
                    maxWidth: 64,
                    widthValue: 16,
                    signed: true,
                    parallelization: 1
                }
            ],
            params: []
        });
    }
}