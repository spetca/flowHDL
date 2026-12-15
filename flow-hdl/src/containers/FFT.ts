import { Block } from "./Block.ts";

export class FFT extends Block {
    constructor() {
        super({
            id: "fft",
            name: "FFT (experimental)",
            type: "defaultNode",
            description: "Fast Fourier Transform",
            icon: "⚡",

            combinatorial: false,
            inputPorts: [
                {
                    name: 'din_0',
                    description: "Time-domain input (complex)",
                    dataType: "complex",
                    widthValue: 16,
                    signed: true,
                }
            ],
            outputPorts: [
                {
                    name: 'dout_0',
                    description: "Frequency-domain output (complex)",
                    dataType: "complex",
                    widthValue: 16,
                    signed: true,
                }
            ],
            params: [
                {
                    id: "N",
                    name: "N",
                    description: "Number of FFT points",
                    value: 64
                },
                {
                    id: "inverse",
                    name: "inverse",
                    description: "Perform Inverse FFT",
                    value: false
                }
            ]
        });
    }
}
