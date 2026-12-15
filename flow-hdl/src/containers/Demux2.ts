import {Block} from "./Block.ts";

export class Demux2 extends Block {
    constructor() {
        super({
            id: "demux2",
            name: "demux2",
            type: "defaultNode",
            description: "1-to-2 demultiplexer: routes din_0 to dout_0 (sel=0) or dout_1 (sel=1)",
            icon: "DMX",
            combinatorial: true,
            inputPorts: [
                {name: "sel", description: "Select (1-bit)", minWidth: 1, maxWidth: 1, widthValue: 1, signed: false, parallelization: 1},
                {name: "din_0", description: "Input signal", minWidth: 1, maxWidth: 512, widthValue: 16, signed: true, parallelization: 1},
            ],
            outputPorts: [
                {name: "dout_0", description: "Output when sel=0", minWidth: 1, maxWidth: 512, widthValue: 16, signed: true, parallelization: 1},
                {name: "dout_1", description: "Output when sel=1", minWidth: 1, maxWidth: 512, widthValue: 16, signed: true, parallelization: 1},
            ],
            params: [],
        });
    }
}
