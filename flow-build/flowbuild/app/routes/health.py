from flask import Blueprint, current_app, jsonify, request

from simulator_tools import inventory, SIMULATORS
from app.services.build_identity import compiler_identity, tool_identity

health_bp = Blueprint('health', __name__)


@health_bp.route('/', methods=['GET'])
def health_check():
    info = {"status": "ok", "capabilities": {"cosim": "scripts.cosim" in current_app.view_functions}}
    if request.args.get("tools") == "1":
        info["rtl"] = {**inventory(), **compiler_identity(),
                       "tools": {key: tool_identity(key) for key in SIMULATORS}}
    return jsonify(info)
