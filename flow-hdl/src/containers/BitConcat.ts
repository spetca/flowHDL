import {Block} from "./Block.ts";

const DEFAULT_N = 2;

const concatPorts = (n: number) =>
    Array.from({length: n}, (_, i) => ({
        name: `din_${i}`, description: i === 0 ? "MSB input" : `Input ${i}`,
        minWidth: 1, maxWidth: 256, widthValue: 16, signed: false, parallelization: 1,
    }));

export class BitConcat extends Block {
    constructor() {
        super({
            id: "bitConcat",
            name: "bit_concat",
            type: "defaultNode",
            description: "Concatenate bits: dout_0 = {din_0, din_1, ...} (din_0 is MSB)",
            icon: "{,}",
            combinatorial: true,
            inputPorts: concatPorts(DEFAULT_N),
            outputPorts: [
                {name: "dout_0", description: "Concatenated output", minWidth: 2, maxWidth: 512, widthValue: 32, signed: false, parallelization: 1},
            ],
            params: [
                {id: "numInputs", name: "Num Inputs", description: "Number of inputs to concatenate (2–16)", value: DEFAULT_N, min: 2, max: 16},
            ],
        });
    }
}
