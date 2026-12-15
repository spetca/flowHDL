import {Block} from "./Block.ts";

export class Ground extends Block {
    constructor() {
        super({
            id: "ground",
            name: "ground",
            type: "defaultNode",
            description: "Constant zero: dout_0 = 0",
            icon: "GND",
            combinatorial: true,
            inputPorts: [],
            outputPorts: [
                {name: "dout_0", description: "Constant zero output", minWidth: 1, maxWidth: 1, widthValue: 1, signed: false, parallelization: 1},
            ],
            params: [],
        });
    }
}
