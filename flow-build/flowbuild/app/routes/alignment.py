"""Pipeline alignment advice for the graph overlay."""
from flask import Blueprint, jsonify, request

from flow_compiler.alignment import analyze_alignment
from flow_compiler.ir_schema import IRValidationError, normalize_and_validate_ir

alignment_bp = Blueprint("alignment", __name__)


@alignment_bp.route("/", methods=["POST"])
def alignment():
    data = request.get_json(silent=True)
    if not isinstance(data, dict) or "module" not in data:
        return jsonify({"success": False, "error": "Missing 'module' field"}), 400
    try:
        accepted = {tuple(item["node_path"]): item["signature"] for item in data.get("accepted", [])}
    except (KeyError, TypeError):
        return jsonify({"success": False, "error": "'accepted' must list node_path and signature"}), 400
    try:
        module, _ = normalize_and_validate_ir(data["module"])
    except IRValidationError as error:
        return jsonify({"success": False, "error": str(error),
                        "diagnostics": [item.as_dict() for item in error.diagnostics]}), 422
    return jsonify({"success": True, **analyze_alignment(module, accepted)}), 200
