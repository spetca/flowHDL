import {Block} from "./Block.ts";

export class Gain extends Block {
    constructor() {
        super({
            id: "gain",
            name: "gain",
            type: "defaultNode",
            description: "Multiply input by a constant integer gain",
            icon: "K×",
            combinatorial: true,
            inputPorts: [
                {name: "din_0", description: "Input signal", minWidth: 1, maxWidth: 512, widthValue: 16, signed: true, parallelization: 1},
            ],
            outputPorts: [
                {name: "dout_0", description: "Scaled output", minWidth: 1, maxWidth: 512, widthValue: 32, signed: true, parallelization: 1},
            ],
            params: [
                {id: "gain", name: "Gain", description: "Integer multiplier constant", value: 1, min: -1000000, max: 1000000},
            ],
        });
    }
}
