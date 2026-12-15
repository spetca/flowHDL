import {Block} from "./Block.ts";

export class InPort extends Block {
    constructor() {
        super({
            id: "inPort",
            name: "in_port",
            type: "inputNode",
            description: "Input port for HDL module",
            icon: "x[n]",

            combinatorial: false,
            inputPorts: [],
            outputPorts: [
                {
                    name: 'dout_0',
                    description: "Output port",

                    // user editable
                    minWidth: 1,
                    maxWidth: 512,
                    widthValue: 16,
                    signed: true,
                    parallelization: 1
                }
            ],
            params: []
        });
    }

}