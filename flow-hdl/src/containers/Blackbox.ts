import {Block} from "./Block.ts";

export class Blackbox extends Block {
    constructor() {
        super({
            id: "blackbox",
            name: "blackbox",
            type: "defaultNode",
            description: "User-supplied HDL block — paste Verilog, SystemVerilog, VHDL, or Amaranth",
            icon: "?",
            combinatorial: false,
            inputPorts: [
                {name: "din_0", description: "Input port (rename/add as needed)", minWidth: 1, maxWidth: 512, widthValue: 16, signed: false, parallelization: 1},
            ],
            outputPorts: [
                {name: "dout_0", description: "Output port (rename/add as needed)", minWidth: 1, maxWidth: 512, widthValue: 16, signed: false, parallelization: 1},
            ],
            params: [
                {id: "module_name", name: "Module Name", description: "Name of the HDL module (must match the definition)", value: "my_module"},
                {id: "hdl_language", name: "HDL Language", description: "verilog, systemverilog, vhdl, or amaranth", value: "verilog"},
                {id: "hdl_content", name: "HDL Content", description: "Full module definition", value: ""},
            ],
        });
    }
}
