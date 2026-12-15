import {Block} from "./Block.ts";

export class Delay extends Block {
    constructor() {
        super({
            id: "delay",
            name: "delay",
            type: "defaultNode",
            description: "Delays input signal by specified number of clock cycles",
            icon: "z^n",

            combinatorial: false,
            inputPorts: [
                {
                    name: "din_0",
                    description: "Input signal to delay",

                    // user editable
                    minWidth: 1,
                    maxWidth: 512,
                    widthValue: 16,
                    signed: true,
                    parallelization: 1,
                },
            ],
            outputPorts: [
                {
                    name: "dout_0",
                    description: "Delayed output signal",

                    // user editable
                    minWidth: 1,
                    maxWidth: 512,
                    widthValue: 16,
                    signed: true,
                    parallelization: 1,
                },
            ],
            params: [
                {
                    id: "delay",
                    name: "Delay",
                    description: "Number of clock cycles to delay",
                    value: 1,
                    min: 0,
                    max: undefined,
                },
                {
                    id: "initialValue",
                    name: "Reset value",
                    description: "Value loaded into every delay stage by synchronous reset",
                    value: 0,
                },
                {
                    id: "useClockEnable",
                    name: "Use clock enable",
                    description: "Update delay state only when the enable input is high",
                    value: false,
                },
                {
                    id: "useLocalReset",
                    name: "Use local reset",
                    description: "Expose a synchronous active-high reset input for this delay",
                    value: false,
                },
            ],
        });
    }
}
