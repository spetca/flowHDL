from flask import Blueprint, current_app, jsonify

health_bp = Blueprint('health', __name__)

@health_bp.route('/', methods=['GET'])
def health_check():
    return jsonify(status="ok", capabilities={"cosim": "scripts.cosim" in current_app.view_functions})
