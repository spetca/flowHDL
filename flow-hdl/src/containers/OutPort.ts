import {Block} from "./Block.ts";

export class OutPort extends Block {
    constructor() {
        super({
            id: "outPort",
            name: "out_port",
            type: "outputNode",
            description: "Output port for HDL module",
            icon: "x[n]",

            combinatorial: false,
            inputPorts: [
                {
                    name: 'din_0',
                    description: "Input port",

                    // user editable
                    minWidth: 1,
                    maxWidth: 512,
                    widthValue: 16,
                    signed: true,
                    parallelization: 1
                }
            ],
            outputPorts: [],
            params: []
        });
    }
}