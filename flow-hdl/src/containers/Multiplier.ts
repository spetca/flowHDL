import {Block} from "./Block.ts";

export class Multiplier extends Block {
    constructor() {
        super({
            id: "multiplier",
            name: "multiplier",
            type: "defaultNode",
            description: "Multiplies two numbers",
            icon: "\\times",

            combinatorial: true,
            inputPorts: [
                {
                    name: 'din_0',
                    description: "First input operand",

                    // user editable
                    minWidth: 1,
                    maxWidth: 32,
                    widthValue: 16,
                    signed: true,
                    parallelization: 1
                }, {
                    name: 'din_1',
                    description: "Second input operand",

                    // user editable
                    minWidth: 1,
                    maxWidth: 32,
                    widthValue: 16,
                    signed: true,
                    parallelization: 1
                }
            ],
            outputPorts: [
                {
                    name: 'dout_0',
                    description: "Product of inputs",

                    // user editable, (Note: output is twice the width)
                    minWidth: 2,
                    maxWidth: 64,
                    widthValue: 32,
                    signed: true,
                    parallelization: 1
                }
            ],
            params: [
                {
                    id: 'width',
                    name: 'Width',
                    description: "Default port width",
                    value: 8,
                    min: 1,
                    max: 32
                }, {
                    id: 'signed',
                    name: "Signed",
                    description: "Whether the multiplier is signed",
                    value: true
                }
            ]
        });
    }
}
