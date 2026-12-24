"""The FlowHDL compiler: a graph in, validated hardware, simulation results and Verilog out.

    from flow_compiler import compile_design, read_design

    design = compile_design(read_design("filter.flow"))
    for file in design.files:
        print(file["filename"])

It needs Amaranth and nothing from the editor or its server. ``python -m flow_compiler --help`` lists the commands.
"""
from flow_compiler.alignment import analyze_alignment
from flow_compiler.compiler import CompiledDesign, compile_design
from flow_compiler.design_file import DesignFileError, parse_design, read_design
from flow_compiler.hardware_faults import HardwareFault
from flow_compiler.ir_schema import IRValidationError, normalize_and_validate_ir
from flow_compiler.simulation import simulate_batch, simulate_experiment, simulate_steps
from flow_compiler.verilog import VerilogConversionError

__all__ = ["CompiledDesign", "DesignFileError", "HardwareFault", "IRValidationError", "VerilogConversionError",
           "analyze_alignment", "compile_design", "normalize_and_validate_ir", "parse_design", "read_design",
           "simulate_batch", "simulate_experiment", "simulate_steps"]
