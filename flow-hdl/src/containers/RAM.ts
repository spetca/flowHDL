import {Block} from "./Block.ts";
import {ramDepthParameter} from '../lib/MemoryConfiguration.ts';

export class RAM extends Block {
    constructor() {
        super({id: "ram", name: "Single-port RAM", type: "defaultNode", icon: "RAM", combinatorial: false,
            description: "One-edge synchronous RAM. Reset clears output, not memory. Real/complex scalar integer/fixed data; complex words pack I high/Q low without extra latency. Target mapping requires qualification.",
            inputPorts: [
                {name: "din_0", description: "Unsigned read/write address", widthValue: 2, signed: false, dataType: "int", parallelization: 1},
                {name: "din_1", description: "Write data", widthValue: 16, signed: true, dataType: "int", parallelization: 1},
                {name: "we", description: "Write enable", widthValue: 1, signed: false, dataType: "int", parallelization: 1},
            ],
            outputPorts: [{name: "dout_0", description: "Registered read data", widthValue: 16, signed: true, dataType: "int", parallelization: 1}],
            params: [
                {id: "words", name: "Initial words", description: "Exact raw decimal integers; complex data uses unsigned packed I-high/Q-low words. Remaining words are zero-filled", value: "0"},
                {id: "mode", name: "Read during write", description: "read_first: old word; write_first: new word; no_change: hold output", value: "read_first"},
                ramDepthParameter(),
            ],
        });
    }
}
