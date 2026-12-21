"""Explicit opt-in execution with bounded lifetime; local trusted users only."""
import json
import os
from pathlib import Path
import signal
import subprocess
import sys
import tempfile
import threading
import queue
from urllib.parse import urlparse

from flask import Response, Blueprint, jsonify, request

scripts_bp = Blueprint("scripts", __name__)
_worker_slot = threading.BoundedSemaphore(1)
WORKER_TIMEOUT = 30
WORKER_RESULT_LIMIT_MIB = 128  # Local desktop captures include full hardware history and VCD.


def execute_worker(payload, timeout=WORKER_TIMEOUT):
    source_root = str(Path(__file__).resolve().parents[2])
    env = dict(os.environ)
    env["PYTHONPATH"] = source_root + os.pathsep + env.get("PYTHONPATH", "")
    env["PYTHONOPTIMIZE"] = "0"  # User assertions must not be optimized away.
    with tempfile.TemporaryDirectory(prefix="flow-script-") as directory:
        result_path = Path(directory) / "result.json"
        process = subprocess.Popen([sys.executable, "-m", "app.services.script_worker", str(result_path)],
            stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
            cwd=directory, env=env, start_new_session=os.name == "posix")
        try:
            process.communicate(json.dumps(payload).encode(), timeout=timeout)
        except subprocess.TimeoutExpired:
            if os.name == "posix":
                try:
                    os.killpg(process.pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass  # Worker exited between timeout detection and termination.
            else:
                process.kill()
            process.communicate()
            return {"success": False, "error": f"Script exceeded {timeout:g} seconds; worker stopped"}, 408
        if process.returncode or not result_path.exists():
            return {"success": False, "error": "Script worker exited without a result"}, 500
        if result_path.stat().st_size > WORKER_RESULT_LIMIT_MIB * 1024 * 1024:
            return {"success": False, "error": f"Script result exceeds {WORKER_RESULT_LIMIT_MIB} MiB. For large tests, use sim.simulate(..., capture='ports', vcd=False) or reduce the number of clocks."}, 422
        try:
            return json.loads(result_path.read_text(encoding="utf-8")), 200
        except (ValueError, UnicodeError):
            return {"success": False, "error": "Invalid script result"}, 500


@scripts_bp.route("/run", methods=["POST"])
def run_script():
    origin = request.headers.get("Origin")
    if origin and origin != "null" and urlparse(origin).hostname not in ("localhost", "127.0.0.1", "::1"):
        return jsonify({"success": False, "error": "Script execution requires a local application origin"}), 403
    payload = request.get_json(silent=True)
    if not isinstance(payload, dict) or payload.get("trusted") is not True:
        return jsonify({"success": False, "error": "Explicit trusted-code consent is required"}), 403
    script = payload.get("script")
    if not isinstance(script, str) or not script.strip() or len(script.encode()) > 65536 or not isinstance(payload.get("module"), dict):
        return jsonify({"success": False, "error": "Provide a module and a nonempty Python script up to 64 KiB"}), 422
    if not _worker_slot.acquire(blocking=False):
        return jsonify({"success": False, "error": "A script is already running; retry after it finishes"}), 409
    try:
        result, status = execute_worker(payload)
        return jsonify(result), status
    finally:
        _worker_slot.release()


_cosim_slot = threading.BoundedSemaphore(1)


@scripts_bp.route("/cosim", methods=["POST"])
def cosim():
    from app.services.cosim import replay_capture
    origin = request.headers.get("Origin")
    if origin and origin != "null" and urlparse(origin).hostname not in ("localhost", "127.0.0.1", "::1"):
        return jsonify(error="Co-simulation requires a local application origin"), 403
    if request.content_length and request.content_length > WORKER_RESULT_LIMIT_MIB * 1024 * 1024:
        return jsonify(error="Capture exceeds the replay size limit"), 413
    payload = request.get_json(silent=True)
    if not isinstance(payload, dict) or not isinstance(payload.get("signals"), dict) or not isinstance(payload.get("module"), dict):
        return jsonify(error="Provide a recorded design and signals"), 422
    if not _cosim_slot.acquire(blocking=False):
        return jsonify(error="Another RTL check is running"), 409
    if request.accept_mimetypes.best == "application/x-ndjson":
        return stream_replay(payload, replay_capture)
    try:
        return jsonify(replay_capture(payload))
    except subprocess.TimeoutExpired:
        return jsonify(error="RTL check timed out after five minutes"), 408
    except (KeyError, ValueError, TypeError, OSError, RuntimeError) as exc:
        return jsonify(error=str(exc)), 422
    finally:
        _cosim_slot.release()


def stream_replay(payload, replay):
    """Keep the simulator slot until the worker finishes, even after a disconnect."""
    events = queue.SimpleQueue()

    def worker():
        remaining = 256 * 1024

        def emit(text):
            nonlocal remaining
            if remaining > 0 and text:
                events.put({"log": text[:remaining]})
                remaining -= len(text)
                if remaining <= 0:
                    events.put({"log": "\nOutput truncated.\n"})

        try:
            events.put({"result": replay(payload, emit=emit)})
        except subprocess.TimeoutExpired:
            events.put({"error": "RTL check timed out after five minutes"})
        except Exception as exc:
            events.put({"error": str(exc) or "RTL check failed"})
        finally:
            _cosim_slot.release()
            events.put(None)

    def lines():
        yield b'{"started":true}\n'
        while (event := events.get()) is not None:
            yield json.dumps(event) + "\n"

    try:
        threading.Thread(target=worker, daemon=True).start()
    except RuntimeError:
        _cosim_slot.release()
        raise
    return Response(lines(), mimetype="application/x-ndjson", headers={"Cache-Control": "no-store"})
