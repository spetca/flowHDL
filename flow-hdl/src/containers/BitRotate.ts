import {Block} from "./Block.ts";

export class BitRotate extends Block {
    constructor() {
        super({
            id: "bitRotate",
            name: "bit_rotate",
            type: "defaultNode",
            description: "Circular bit rotation: rotate din_0 left or right by amount bits",
            icon: "↻",
            combinatorial: true,
            inputPorts: [
                {name: "din_0", description: "Input signal", minWidth: 1, maxWidth: 512, widthValue: 16, signed: false, parallelization: 1},
            ],
            outputPorts: [
                {name: "dout_0", description: "Rotated output (same width)", minWidth: 1, maxWidth: 512, widthValue: 16, signed: false, parallelization: 1},
            ],
            params: [
                {id: "amount", name: "Amount", description: "Number of positions to rotate (0–63; 0 passes the input through)", value: 1, min: 0, max: 63},
                {id: "direction", name: "Direction", description: "Rotation direction: left or right", value: "left"},
            ],
        });
    }
}
