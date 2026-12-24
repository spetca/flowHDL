"""Public machine-readable block capability catalog."""

from flask import Blueprint, jsonify

from flow_compiler.block_contracts import public_block_contract_catalog


block_contracts_bp = Blueprint("block_contracts", __name__)


@block_contracts_bp.route("/", methods=["GET"])
def block_contracts():
    return jsonify(public_block_contract_catalog()), 200
