import {Block} from "./Block.ts";

/** Registered running sum. State updates on the active edge; controls are opt-in. */
export class Accumulator extends Block {
    constructor() {
        super({
            id: "accumulator",
            name: "accumulator",
            type: "defaultNode",
            description: "Registered running sum: y[n] = y[n-1] + din",
            icon: "Σz",
            combinatorial: false,
            inputPorts: [
                {name: "din_0", description: "Value added each clock", minWidth: 1, maxWidth: 512, widthValue: 16, signed: true, parallelization: 1},
            ],
            outputPorts: [
                {name: "dout_0", description: "Running sum", minWidth: 1, maxWidth: 512, widthValue: 16, signed: true, parallelization: 1},
            ],
            params: [
                {id: "initialValue", name: "Reset value", description: "Value loaded by reset", value: 0},
                {id: "useClockEnable", name: "Use clock enable", description: "Expose enable; low holds the accumulator", value: false},
                {id: "useLocalReset", name: "Use local reset", description: "Expose a synchronous active-high local reset", value: false},
            ],
        });
    }
}
