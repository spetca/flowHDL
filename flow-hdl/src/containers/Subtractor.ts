import {Block} from "./Block.ts";

export class Subtractor extends Block {
    constructor() {
        super({
            id: "subtractor",
            name: "subtractor",
            type: "defaultNode",
            description: "Subtracts din_1 from din_0 (din_0 - din_1)",
            icon: "-",
            combinatorial: true,
            inputPorts: [
                {name: "din_0", description: "Minuend", minWidth: 1, maxWidth: 64, widthValue: 16, signed: true, parallelization: 1},
                {name: "din_1", description: "Subtrahend", minWidth: 1, maxWidth: 64, widthValue: 16, signed: true, parallelization: 1},
            ],
            outputPorts: [
                {name: "dout_0", description: "Difference (din_0 - din_1)", minWidth: 1, maxWidth: 64, widthValue: 16, signed: true, parallelization: 1},
            ],
            params: [],
        });
    }
}
