import {Block} from "./Block.ts";

export class Terminate extends Block {
    constructor() {
        super({
            id: "terminate",
            name: "terminate",
            type: "defaultNode",
            description: "Terminates an unconnected signal (sink)",
            icon: "⏚",
            combinatorial: true,
            inputPorts: [
                {name: "din_0", description: "Signal to terminate", minWidth: 1, maxWidth: 512, widthValue: 16, signed: true, parallelization: 1},
            ],
            outputPorts: [],
            params: [],
        });
    }
}
