import {Block} from "./Block.ts";

/** Fixed-coefficient streaming FIR. Tap 0 is the current sample. */
export class FIR extends Block {
    constructor() {
        super({
            id: "fir",
            name: "FIR",
            type: "defaultNode",
            description: "Registered real/complex FIR: decimal real coefficients, automatic tap count and symmetric pre-add sharing. Coefficients round nearest-even to their signed format. Full-precision arithmetic then output floor/wrap; input/output fraction bits must match. One sample per enabled clock.",
            icon: "FIR",
            combinatorial: false,
            inputPorts: [{name: "din_0", description: "Input sample", minWidth: 1, maxWidth: 512, widthValue: 16, signed: true, parallelization: 1}],
            outputPorts: [{name: "dout_0", description: "Filtered sample", minWidth: 1, maxWidth: 512, widthValue: 32, signed: true, parallelization: 1}],
            params: [
                {id: "coefficients", name: "Coefficients", description: "2–64 decimal coefficients, tap 0 first; list length determines taps", value: "0.25,0.5,0.25"},
                {id: "coefficientWidth", name: "Coefficient width", description: "Signed coefficient word width", value: 18, min: 2, max: 64},
                {id: "coefficientFractionBits", name: "Coefficient fraction bits", description: "Nearest-even coefficient quantization; must be less than width", value: 16, min: 0, max: 63},
                {id: "useClockEnable", name: "Use clock enable", description: "Expose enable; low holds history and output", value: false},
                {id: "useLocalReset", name: "Use local reset", description: "Expose a synchronous active-high local reset", value: false},
                {id: "initialValue", name: "History reset value", description: "Value loaded into every history stage; output resets to zero", value: 0, min: -32768, max: 32767},
            ],
        });
    }
}
