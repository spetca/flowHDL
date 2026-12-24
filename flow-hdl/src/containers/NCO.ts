import { Block } from "./Block.ts";

export class NCO extends Block {
    constructor() {
        super({
            id: "nco",
            name: "NCO",
            type: "defaultNode",
            description: "Numerically Controlled Oscillator. Quarter-wave LUT with quadrant symmetry — one ROM, two async ports, no separate cosine table.",
            icon: "∿",

            combinatorial: false,
            inputPorts: [
                {
                    name: 'phase_inc',
                    description: "Phase increment — sets output frequency. f_out = phase_inc / 2^accum_width * f_clk",
                    widthValue: 32,
                    signed: false,
                }
            ],
            outputPorts: [
                {
                    name: 'sin',
                    description: "Sine output (signed, output_width bits)",
                    widthValue: 16,
                    signed: true,
                },
                {
                    name: 'cos',
                    description: "Cosine output (signed, output_width bits)",
                    widthValue: 16,
                    signed: true,
                }
            ],
            params: [
                {
                    id: "accum_width",
                    name: "accum_width",
                    description: "Phase accumulator bit width. Frequency resolution = f_clk / 2^accum_width",
                    value: 32,
                    min: 8,
                    max: 64,
                },
                {
                    id: "lut_size",
                    name: "lut_size",
                    description: "Log2 of full-period LUT size (must be >= 4). Quarter-wave depth = 2^(lut_size-2). e.g. 10 → 256-entry quarter-wave",
                    value: 10,
                    min: 4,
                    max: 16,
                },
                {
                    id: "output_width",
                    name: "output_width",
                    description: "Amplitude bit width of sin/cos outputs (signed). Also sets LUT word width.",
                    value: 16,
                    min: 4,
                    max: 32,
                },
                {
                    id: "phase_trunc",
                    name: "phase_trunc",
                    description: "Number of top accumulator bits to ignore. Each one doubles the output frequency for the same phase increment. 0 looks up the top lut_size bits.",
                    value: 0,
                    min: 0,
                    max: 32,
                },
            ]
        });
    }
}
