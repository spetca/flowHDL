"""Python tests, sweeps and RTL checks. Explicit opt-in execution for local trusted users only."""
import json
from urllib.parse import urlparse

from flask import Blueprint, Response, jsonify, request, send_file

from flow_runtime.job_queue import RESULT_LIMIT_MIB, Limits, get_queue
from flow_runtime.sweeps import MAXIMUM_CASES
from simulator_tools import SIMULATORS

scripts_bp = Blueprint("scripts", __name__)


def execute_worker(payload, timeout=None):
    """Run one test through the queue and wait for it. Return its result and an HTTP status."""
    return _wait(get_queue().submit("script", payload, time_seconds=timeout))


def _wait(job):
    job.ended.wait()
    try:
        if job.state == "stopped":
            return {"success": False, "error": "Stopped"}, 409
        if job.error:
            message, status = job.error
            return {"success": False, "error": message}, status
        return json.loads((job.directory / "result.json").read_text(encoding="utf-8")), 200
    finally:
        get_queue().forget([job.id])


@scripts_bp.before_request
def require_local_origin():
    origin = request.headers.get("Origin")
    if origin and origin != "null" and urlparse(origin).hostname not in ("localhost", "127.0.0.1", "::1"):
        return jsonify({"success": False, "error": "Script execution requires a local application origin"}), 403


def _script_error(payload):
    if not isinstance(payload, dict) or payload.get("trusted") is not True:
        return "Explicit trusted-code consent is required", 403
    script = payload.get("script")
    if not isinstance(script, str) or not script.strip() or len(script.encode()) > 65536 or not isinstance(payload.get("module"), dict):
        return "Provide a module and a nonempty Python script up to 64 KiB", 422
    case = payload.get("case")
    if case is not None and not (isinstance(case, dict) and type(case.get("total")) is int and 1 <= case["total"] <= MAXIMUM_CASES
                                 and type(case.get("index")) is int and 0 <= case["index"] < case["total"]
                                 and isinstance(case.get("values"), list)):
        return "Invalid sweep case", 422
    return None


def _replay_error(payload):
    if not isinstance(payload, dict) or not isinstance(payload.get("signals"), dict) or not isinstance(payload.get("module"), dict):
        return "Provide a recorded design and signals", 422
    if payload.get("simulator") not in SIMULATORS:
        return "Choose Icarus Verilog, Verilator or QuestaSim", 422
    return None


def _valid_plan(plan):
    if not isinstance(plan, dict):
        return False
    names, values, total = plan.get("names"), plan.get("values"), 1
    if not isinstance(names, list) or not isinstance(values, list) or not 1 <= len(names) == len(values):
        return False
    for item in values:
        if not isinstance(item, list) or not item:
            return False
        total *= len(item)
    return all(isinstance(name, str) for name in names) and type(plan.get("total")) is int and total == plan["total"] <= MAXIMUM_CASES


@scripts_bp.route("/run", methods=["POST"])
def run_script():
    """Run one test and answer when it has finished."""
    payload = request.get_json(silent=True)
    if error := _script_error(payload):
        return jsonify({"success": False, "error": error[0]}), error[1]
    result, status = execute_worker(payload)
    return jsonify(result), status


@scripts_bp.route("/cosim", methods=["POST"])
def cosim():
    """Check one recording against the exported RTL and answer when it has finished."""
    if request.content_length and request.content_length > RESULT_LIMIT_MIB * 1024 * 1024:
        return jsonify(error="Capture exceeds the replay size limit"), 413
    payload = request.get_json(silent=True)
    if error := _replay_error(payload):
        return jsonify(error=error[0]), error[1]
    result, status = _wait(get_queue().submit("rtl", payload, simulator=payload["simulator"]))
    if "result" in result:
        return jsonify(result["result"])
    return jsonify(error=result["error"]), status if status != 200 else 422


@scripts_bp.route("/jobs", methods=["POST"])
def submit_job():
    """Queue a test, a sweep or an RTL check. The caller polls it, and it stops when nobody does."""
    if request.content_length and request.content_length > RESULT_LIMIT_MIB * 1024 * 1024:
        return jsonify(error="The request exceeds the size limit"), 413
    data = request.get_json(silent=True)
    data = data if isinstance(data, dict) else {}
    kind, payload, simulator = data.get("kind"), data.get("payload"), data.get("simulator")
    queue = get_queue()
    if kind == "rtl":
        error = _replay_error(payload)
        if not error:
            return jsonify(id=queue.submit("rtl", payload, simulator=payload["simulator"], leased=True).id)
    elif kind in ("script", "sweep"):
        error = _script_error(payload)
        if not error and kind == "script":
            return jsonify(id=queue.submit("script", payload, leased=True).id)
        if not error and not _valid_plan(data.get("plan")):
            error = "Invalid sweep plan", 422
        if not error and simulator is not None and simulator not in SIMULATORS:
            error = "Choose Icarus Verilog, Verilator or QuestaSim", 422
        if not error:
            return jsonify(id=queue.submit_sweep(payload, data["plan"], simulator=simulator,
                                                 coverage=data.get("coverage") is True, leased=True).id)
    else:
        error = "Unknown job kind", 422
    return jsonify(error=error[0]), error[1]


@scripts_bp.errorhandler(OSError)
def storage_failed(error):
    return jsonify(success=False, error=f"Flow could not store this run: {error}"), 500


def _identities(data):
    value = data.get("ids") if isinstance(data, dict) else None
    return value if isinstance(value, list) and all(isinstance(item, str) for item in value) else None


@scripts_bp.route("/jobs/poll", methods=["POST"])
def poll_jobs():
    data = request.get_json(silent=True)
    seen = data.get("seen") if isinstance(data, dict) else None
    if not isinstance(seen, dict) or any(type(value) is not int or value < 0 for value in seen.values()):
        return jsonify(error="'seen' must map job IDs to positions"), 422
    # jsonify sorts keys. The columns of a sweep keep the order in which the script filled meta.
    return Response(json.dumps(get_queue().poll(seen)), mimetype="application/json")


@scripts_bp.route("/jobs/<identity>/result", methods=["GET"])
def job_result(identity):
    job = get_queue().find(identity)
    if job is None or job.state != "done" or not hasattr(job, "error"):
        return jsonify(error="No result for this job"), 404
    if job.error:
        message, status = job.error
        return jsonify({"success": False, "error": message}), status
    return send_file(job.directory / "result.json", mimetype="application/json", max_age=0)


@scripts_bp.route("/jobs/cancel", methods=["POST"])
def cancel_jobs():
    identities = _identities(request.get_json(silent=True))
    if identities is None:
        return jsonify(error="'ids' must be a list of job IDs"), 422
    get_queue().cancel(identities)
    return jsonify(success=True)


@scripts_bp.route("/jobs/forget", methods=["POST"])
def forget_jobs():
    identities = _identities(request.get_json(silent=True))
    if identities is None:
        return jsonify(error="'ids' must be a list of job IDs"), 422
    get_queue().forget(identities)
    return jsonify(success=True)


@scripts_bp.route("/limits", methods=["GET", "POST"])
def limits():
    queue = get_queue()
    if request.method == "POST":
        try:
            queue.set_limits(Limits.parse(request.get_json(silent=True)))
        except ValueError as error:
            return jsonify(error=str(error)), 422
    return jsonify(queue.usage())
