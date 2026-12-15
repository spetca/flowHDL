import {Block} from "./Block.ts";

export class Quantize extends Block {
    constructor() {
        super({
            id: "quantize",
            name: "quantize",
            type: "defaultNode",
            description: "Explicit fixed-point cast with selectable rounding and overflow behavior",
            icon: "Q",
            combinatorial: true,
            inputPorts: [{
                name: "din_0", description: "Value to quantize", minWidth: 1, maxWidth: 512,
                widthValue: 16, signed: true, parallelization: 1,
                dataType: "fixed", fractionBits: 15,
            }],
            outputPorts: [
                {
                    name: "dout_0", description: "Quantized value", minWidth: 1, maxWidth: 512,
                    widthValue: 8, signed: true, parallelization: 1,
                    dataType: "fixed", fractionBits: 7,
                },
                {
                    name: "overflow", description: "One when the rescaled value exceeded the output range",
                    minWidth: 1, maxWidth: 1, widthValue: 1, signed: false,
                    parallelization: 1, dataType: "int", fractionBits: 0,
                },
            ],
            params: [
                {id: "rounding", name: "Rounding", description: "floor | toward_zero | half_up | nearest_even", value: "nearest_even"},
                {id: "overflow", name: "Overflow", description: "wrap | saturate", value: "saturate"},
            ],
        });
    }
}
