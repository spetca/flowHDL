"""HTTP access to the simulator in `flow_compiler.simulation`."""
import logging

from flask import Blueprint, jsonify, request

from flow_compiler.hardware_faults import HardwareFault
from flow_compiler.ir_schema import IRValidationError
from flow_compiler.simulation import (RequestError, UnknownProbes, simulate_batch, simulate_experiment,
                                      simulate_steps)

simulate_bp = Blueprint('simulation', __name__)
logger = logging.getLogger(__name__)


def _respond(simulate):
    """Run one request and give each kind of failure its status."""
    def failure(error, status, **details):
        return jsonify(success=False, error=str(error), **details), status

    try:
        return jsonify(simulate(request.get_json(silent=True))), 200
    except IRValidationError as error:
        return failure(error, 422, diagnostics=[item.as_dict() for item in error.diagnostics])
    except HardwareFault as error:
        return failure(error, 422, diagnostics=error.diagnostics)
    except UnknownProbes as error:
        return failure(error, 422, unknownProbes=error.probes)
    except RequestError as error:
        return failure(error, 400)
    except ValueError as error:
        return failure(error, 422)
    except Exception as error:
        logger.exception("Simulation failed")
        return failure(error, 500)


@simulate_bp.route('/amaranth', methods=['POST'])
def steps():
    return _respond(simulate_steps)


@simulate_bp.route('/batch', methods=['POST'])
def batch():
    return _respond(simulate_batch)


@simulate_bp.route('/experiment', methods=['POST'])
def experiment():
    return _respond(simulate_experiment)
