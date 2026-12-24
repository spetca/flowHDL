"""Fast compiler-front-end validation without HDL generation or simulation."""

import logging

from flask import Blueprint, jsonify, request

from flow_compiler.ir_schema import IRValidationError, normalize_and_validate_ir


logger = logging.getLogger(__name__)
validate_bp = Blueprint("validation", __name__)


@validate_bp.route("/", methods=["POST"])
def validate():
    """Validate and normalize Design IR without lowering or executing hardware."""
    data = request.get_json(silent=True)
    if not isinstance(data, dict) or "module" not in data:
        return jsonify({"success": False, "error": "Missing 'module' field"}), 400

    try:
        _, diagnostics = normalize_and_validate_ir(data["module"])
        return jsonify({"success": True, "diagnostics": diagnostics}), 200
    except IRValidationError as error:
        details = [item.as_dict() for item in error.diagnostics]
        logger.debug("Design validation failed: %s", error)
        return jsonify({
            "success": False,
            "error": str(error),
            "diagnostics": details,
        }), 422
