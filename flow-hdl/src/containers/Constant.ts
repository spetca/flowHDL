import {Block} from "./Block.ts";

export class Constant extends Block {
    constructor() {
        super({
            id: "constant",
            name: "constant",
            type: "defaultNode",
            description: "Emits a constant value",
            icon: "K",
            combinatorial: true,
            inputPorts: [],
            outputPorts: [
                {name: "dout_0", description: "Constant output value", minWidth: 1, maxWidth: 512, widthValue: 16, signed: false, parallelization: 1},
            ],
            params: [
                {id: "value", name: "Value", description: "Constant integer value", value: 0, min: undefined, max: undefined},
            ],
        });
    }
}
