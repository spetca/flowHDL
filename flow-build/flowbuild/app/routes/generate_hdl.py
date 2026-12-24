"""HTTP access to the exporter in `flow_compiler.compiler`."""
import logging

from flask import Blueprint, jsonify, request, send_file

from app.services.difi_axis import bundle
from flow_compiler.compiler import compile_design
from flow_compiler.ir_schema import IRValidationError
from flow_compiler.verilog import VerilogConversionError

logger = logging.getLogger(__name__)
generate_hdl_bp = Blueprint("hdl_generation", __name__)


@generate_hdl_bp.route("/", methods=["POST"])
def generate_hdl():
    """
    Generate Amaranth HDL and Verilog from a TModuleConfig. A failed conversion is an error, not a partial export.

    Request:  {"module": <TModuleConfig>, "language": "amaranth"}
    Response: {"success": true, "files": [{"filename": "...", "content": "..."}]}
    """
    data = request.get_json(silent=True)
    if not isinstance(data, dict) or "module" not in data:
        return jsonify({"success": False, "error": "Missing 'module' field"}), 400
    try:
        design = compile_design(data["module"])
        if "axi" in data:
            archive = bundle(design.module, design.files, data["axi"])
            return send_file(archive, mimetype="application/zip", as_attachment=True,
                             download_name=data["axi"]["profile"] + ".zip")
        return jsonify({"success": True, "files": design.files, "diagnostics": design.diagnostics}), 200

    except IRValidationError as e:
        logger.warning("HDL generation failed (IR validation): %s", e)
        return jsonify({"success": False, "error": str(e),
                        "diagnostics": [item.as_dict() for item in e.diagnostics]}), 422
    except VerilogConversionError as e:
        logger.exception("Verilog conversion failed")
        return jsonify({"success": False, "error": str(e), "diagnostics": e.diagnostics}), 500
    except ValueError as e:
        logger.warning("HDL generation failed (graph error): %s", e)
        return jsonify({"success": False, "error": str(e)}), 422
    except Exception as e:
        logger.exception("HDL generation error")
        return jsonify({"success": False, "error": str(e)}), 500
