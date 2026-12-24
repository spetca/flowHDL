"""Explicit graph expansion endpoint. Saving/opening/simulating never invokes it."""
from flask import Blueprint, jsonify, request
from flow_compiler.library_generators import expand_library, generator_catalog
from flow_compiler.ir_schema import IRValidationError

library_generators_bp = Blueprint("library_generators", __name__)


@library_generators_bp.get("/")
def catalog():
    return jsonify({"formatVersion": 1, "generators": generator_catalog()})


@library_generators_bp.post("/expand")
def expand():
    if request.content_length is not None and request.content_length > 16384:
        return jsonify({"success": False, "error": "Generator request exceeds 16 KiB"}), 413
    try:
        return jsonify(expand_library(request.get_json(silent=True)))
    except ValueError as error:
        return jsonify({"success": False, "error": str(error)}), 422
    except IRValidationError as error:
        return jsonify({"success": False, "error": str(error),
                        "diagnostics": [item.as_dict() for item in error.diagnostics]}), 422
