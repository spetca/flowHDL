import {Block} from "./Block.ts";

const DEFAULT_N = 4;

const dataPorts = (n: number) =>
    Array.from({length: n}, (_, i) => ({
        name: `din_${i}`, description: `Input ${i}`,
        minWidth: 1, maxWidth: 512, widthValue: 16, signed: true, parallelization: 1,
    }));

export class MultiportSwitch extends Block {
    constructor() {
        super({
            id: "multiportSwitch",
            name: "multiport_switch",
            type: "defaultNode",
            description: "Routes one of N inputs to output based on sel index",
            icon: "SW",
            combinatorial: true,
            inputPorts: [
                {name: "sel", description: "Select index", minWidth: 1, maxWidth: 8, widthValue: 2, signed: false, parallelization: 1},
                ...dataPorts(DEFAULT_N),
            ],
            outputPorts: [
                {name: "dout_0", description: "Selected output", minWidth: 1, maxWidth: 512, widthValue: 16, signed: true, parallelization: 1},
            ],
            params: [
                {id: "numInputs", name: "Num Inputs", description: "Number of data inputs (2–16)", value: DEFAULT_N, min: 2, max: 16},
            ],
        });
    }
}
