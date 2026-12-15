import { Block } from "./Block.ts";

export class CORDIC extends Block {
    constructor() {
        super({
            id: "cordic",
            name: "CORDIC (experimental)",
            type: "defaultNode",
            description: "Coordinate Rotation Digital Computer",
            icon: "↺",

            combinatorial: false,
            inputPorts: [
                {
                    name: 'x_in',
                    description: "Initial X coordinate",
                    widthValue: 16,
                    signed: true,
                },
                {
                    name: 'y_in',
                    description: "Initial Y coordinate",
                    widthValue: 16,
                    signed: true,
                },
                {
                    name: 'phase_in',
                    description: "Initial phase (radians/fixed-point)",
                    widthValue: 16,
                    signed: true,
                }
            ],
            outputPorts: [
                {
                    name: 'x_out',
                    description: "Rotated X coordinate (Magnitude)",
                    widthValue: 16,
                    signed: true,
                },
                {
                    name: 'y_out',
                    description: "Rotated Y coordinate (Phase Error)",
                    widthValue: 16,
                    signed: true,
                },
                {
                    name: 'phase_out',
                    description: "Accumulated phase",
                    widthValue: 16,
                    signed: true,
                }
            ],
            params: [
                {
                    id: "iterations",
                    name: "iterations",
                    description: "Number of CORDIC iterations",
                    value: 12
                },
                {
                    id: "mode",
                    name: "mode",
                    description: "CORDIC Mode (Rotation/Vectoring)",
                    value: "rotation"
                }
            ]
        });
    }
}
