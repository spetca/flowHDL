import {Block} from "./Block.ts";

/** Watches a condition during simulation. The exported hardware contains no logic for it. */
export class Assertion extends Block {
    constructor() {
        super({
            id: "assertion",
            name: "assertion",
            type: "defaultNode",
            description: "Stop the simulation when the condition is zero",
            icon: "\\models",
            combinatorial: true,
            inputPorts: [
                {name: "din_0", description: "Condition that must hold on every clock", minWidth: 1, maxWidth: 512, widthValue: 1, signed: false, parallelization: 1},
            ],
            outputPorts: [],
            params: [
                {id: "message", name: "Message", description: "Shown when the assertion fails", value: ""},
                {id: "useClockEnable", name: "Use enable", description: "Expose enable; the condition is only checked while it is high", value: false},
            ],
        });
    }
}
