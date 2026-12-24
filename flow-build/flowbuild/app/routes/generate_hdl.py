import logging
import importlib.util
import re
import tempfile
import os
import uuid
from flask import Blueprint, request, jsonify
from app.services.hdl_generator import generate_validated_amaranth
from app.services.hdl_generator.graph_utils import sanitize_identifier
from app.services.hdl_generator.module_names import readable_module_names
from app.services.hdl_generator.rtl_trace import python_origins, instance_paths, trace_file
from app.services.ir_schema import IRValidationError, normalize_and_validate_ir

logger = logging.getLogger(__name__)
generate_hdl_bp = Blueprint("hdl_generation", __name__)

AMARANTH_HEADER = (
    "from amaranth import *\n"
    "from amaranth.hdl import signed, unsigned\n\n\n"
)


class VerilogConversionError(RuntimeError):
    """The graph is valid, but its generated hardware could not be converted to Verilog."""

    def __init__(self, cause: Exception | str):
        super().__init__(f"Verilog conversion failed: {str(cause) or type(cause).__name__}")
        self.diagnostics = [{"code": "E_VERILOG_CONVERSION", "severity": "error", "message": str(self)}]


def _load_module(source: str, tag: str):
    """Write source to a temp file and import it as a module named tag."""
    with tempfile.NamedTemporaryFile(mode="w", suffix=".py", delete=False) as f:
        f.write(source)
        tmp = f.name
    try:
        spec = importlib.util.spec_from_file_location(tag, tmp)
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
        return mod
    finally:
        os.unlink(tmp)


def _convert_class(mod, class_name: str, name: str = "top") -> str:
    """Convert a single Elaboratable class from an already-loaded module to Verilog."""
    try:
        from amaranth.back.verilog import convert
        cls = getattr(mod, class_name)
        dut = cls()
        return convert(dut, ports=dut.ports(), name=name)
    except Exception as e:
        raise VerilogConversionError(e) from e


def _extract_verilog_module_name(verilog: str) -> str | None:
    """Return the first module name from a Verilog source string."""
    m = re.search(r'(?m)^\s*(?:\(\*[^*]*\*\)\s*)*module\s+(\\\S+|[^\s(]+)\s*\(', verilog)
    return m.group(1) if m else None




def _verilog_files(
    combined_source: str,
    top_class_name: str,
    class_registry: dict[str, list[str]],
    module_name: str,
    inst_class_map: dict[str, str],
    module_config: dict | None = None,
    reserved_names: tuple[str, ...] = (),
) -> list[dict]:
    """
    Partition one complete conversion into files with scoped module names.
    Child interfaces are those produced in context, not independently rebuilt.
    """
    # Use a unique tag to dodge Amaranth's class-name cache for the top-level.
    unique_tag = f"FlowGen_{uuid.uuid4().hex[:8]}"

    # Rename only the top-level class so submodule references stay valid.
    matches = list(re.finditer(r'(?m)^class (\w+)\(Elaboratable\):', combined_source))
    if matches:
        last = matches[-1]
        source_for_load = (
            combined_source[:last.start()]
            + f'class {unique_tag}(Elaboratable):'
            + combined_source[last.end():]
        )
    else:
        source_for_load = combined_source
        unique_tag = top_class_name

    tag = f"flowmod_{uuid.uuid4().hex[:8]}"
    try:
        mod = _load_module(source_for_load, tag)
    except Exception as e:
        raise VerilogConversionError(e) from e

    # Partition one conversion, retaining its exact optimized child interfaces.
    # Independently converting each child can choose different port aliases
    # (e.g. sum_dout_0 versus inner_y), yielding invalid parent instantiations.
    top_verilog = _convert_class(mod, unique_tag, module_name)
    *complete, remainder = re.split(r'(?m)^endmodule\s*$', top_verilog)
    if re.search(r'(?m)^module\s+', remainder):
        raise VerilogConversionError("the converter returned an unfinished module")
    blocks = [block + "\nendmodule\n" for block in complete if re.search(r'(?m)^module\s+', block)]
    # A single-port header may end immediately before a Yosys (* attribute *).
    # Stop at the opening parenthesis, even without whitespace after the name.
    names = [_extract_verilog_module_name(block) for block in blocks]
    if None in names:
        raise VerilogConversionError("could not parse an exported module header")
    if module_name not in [name.lstrip("\\") for name in names]:
        raise VerilogConversionError(f"the export does not contain the top-level module '{module_name}'")
    renames = readable_module_names(names, module_config or {}, reserved=[module_name, *reserved_names], top_name=module_name)
    origins = python_origins(combined_source)
    instances, scopes = instance_paths(module_config) if module_config else ({}, {})
    prefix = "\\" + module_name + "."
    files = []
    for name, block in zip(names, blocks):
        for old, new in renames.items():
            # Escaped Verilog identifiers end at whitespace; do not replace
            # prefix matches in nested paths or similarly named signals.
            block = re.sub(re.escape(old) + r'(?=\s)', lambda _: new, block)
        filename = module_name if name.lstrip('\\') == module_name else renames.get(name, sanitize_identifier(name))
        scope = name[len(prefix):] if name.startswith(prefix) else ""
        block, trace = trace_file(block, origins, mod.__file__, module_name + ".py",
                                  instances.get(scope), scopes.get(scope, {}))
        files.append({"filename": f"{filename}.v", "content": block, "trace": trace})
    return files


@generate_hdl_bp.route("/", methods=["POST"])
def generate_hdl():
    """
    Generate Amaranth HDL and Verilog from a TModuleConfig. A failed conversion is an error, not a partial export.

    Request:  {"module": <TModuleConfig>, "language": "amaranth"}
    Response: {"success": true, "files": [{"filename": "...", "content": "..."}]}
    """
    try:
        data = request.get_json(silent=True)
        if not isinstance(data, dict) or "module" not in data:
            return jsonify({"success": False, "error": "Missing 'module' field"}), 400

        module_config, diagnostics = normalize_and_validate_ir(data["module"])
        source, extra_files, class_registry, inst_class_map = generate_validated_amaranth(module_config)

        module_name = sanitize_identifier(module_config.get("name", "flow_module"))
        from app.services.hdl_generator.graph_utils import to_class_name
        top_class_name = to_class_name(module_name) or "FlowModule"

        files = [{"filename": f"{module_name}.py", "content": source}]

        reserved_names = tuple(os.path.splitext(file['filename'])[0] for file in extra_files)
        verilog_files = _verilog_files(source, top_class_name, class_registry, module_name, inst_class_map, module_config, reserved_names)
        files.extend(verilog_files)

        files.extend(extra_files)
        if "axi" in data:
            from flask import send_file
            from app.services.difi_axis import bundle
            archive = bundle(module_config, files, data["axi"])
            return send_file(archive, mimetype="application/zip", as_attachment=True,
                             download_name=data["axi"]["profile"] + ".zip")

        return jsonify({"success": True, "files": files, "diagnostics": diagnostics}), 200

    except IRValidationError as e:
        details = [item.as_dict() for item in e.diagnostics]
        logger.warning("HDL generation failed (IR validation): %s", e)
        return jsonify({
            "success": False,
            "error": str(e),
            "diagnostics": details,
        }), 422

    except VerilogConversionError as e:
        logger.exception("Verilog conversion failed")
        return jsonify({"success": False, "error": str(e), "diagnostics": e.diagnostics}), 500

    except ValueError as e:
        logger.warning("HDL generation failed (graph error): %s", e)
        return jsonify({"success": False, "error": str(e)}), 422

    except Exception as e:
        logger.exception("HDL generation error")
        return jsonify({"success": False, "error": str(e)}), 500
