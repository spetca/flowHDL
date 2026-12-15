import {Block} from "./Block.ts";

export class ROM extends Block {
    constructor() {
        super({id: "rom", name: "ROM", type: "defaultNode", icon: "ROM", combinatorial: false,
            description: "Synchronous ROM: one read edge, scalar integer/fixed data. Global reset clears output, not contents. Unused addresses return zero. Address width must match table depth.",
            inputPorts: [{name: "din_0", description: "Unsigned address", widthValue: 2, signed: false, dataType: "int", parallelization: 1}],
            outputPorts: [{name: "dout_0", description: "Read data", widthValue: 16, signed: true, dataType: "int", parallelization: 1}],
            params: [{id: "words", name: "Words", description: "Comma-separated raw integers, address 0 first; exact decimal text", value: "0,1,2,3"}],
        });
    }
}
