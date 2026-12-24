"""Compile one design from a graph to Verilog, without the editor or its server."""
from dataclasses import dataclass

from flow_compiler.ir_schema import normalize_and_validate_ir
from flow_compiler.verilog import generate_files


@dataclass(frozen=True)
class CompiledDesign:
    module: dict             # The validated and normalized graph.
    diagnostics: list[dict]  # Warnings only: errors raise.
    files: list[dict]        # {"filename", "content"}: Amaranth source, Verilog and any user HDL.


def compile_design(module: dict) -> CompiledDesign:
    """Validate a flow-ir graph and export it. Raises IRValidationError or VerilogConversionError."""
    normalized, diagnostics = normalize_and_validate_ir(module)
    return CompiledDesign(normalized, diagnostics, generate_files(normalized))
