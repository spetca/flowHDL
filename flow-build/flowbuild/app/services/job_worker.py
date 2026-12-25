"""One process for one job of the queue: a Python test, a sweep case or an RTL check.

The queue keeps the other end of standard input open. When that end closes, Flow has stopped or crashed,
and this process ends together with the simulators it started.
"""
import contextlib
import hashlib
import json
import os
from pathlib import Path
import signal
import sys
import threading

from app.services import job_progress
from app.services.processes import kill_descendants

LOG_LIMIT = 256 * 1024


def end_with_parent():
    lifeline = os.dup(0)
    null = os.open(os.devnull, os.O_RDONLY)
    os.dup2(null, 0)  # Neither the script nor a simulator can read the lifeline.
    os.close(null)

    def watch():
        with contextlib.suppress(OSError):
            while os.read(lifeline, 1):
                pass
        with contextlib.suppress(Exception):
            kill_descendants()
        if os.name == "posix":
            os.killpg(os.getpgrp(), signal.SIGKILL)
        os._exit(1)

    threading.Thread(target=watch, daemon=True).start()


def limited_log(text):
    limited_log.remaining -= len(text)
    if limited_log.remaining > 0:
        print(text, end="", flush=True)
    elif limited_log.remaining + len(text) > 0:
        print("\nOutput truncated.\n", flush=True)


limited_log.remaining = LOG_LIMIT


def capture_digest(captures):
    """Identify the stimulus and the recorded signals of one case."""
    content = [[c["designRevision"], c["clocks"], c["signals"], c["request"].get("controls", {}).get("reset", [])]
               for c in captures]
    return hashlib.sha256(json.dumps(content, sort_keys=True).encode()).hexdigest()


def replay_all(captures, simulator, coverage, directory):
    """Replay the recordings of a case. Stop at the first difference."""
    from app.services.cosim import replay_capture
    report = {"status": "match", "samples": 0, "checked": 0, "total": len(captures), "build": None, "lineCoverage": []}
    try:
        for capture in captures:
            limited_log(f"\n{capture['id']} · {capture['clocks']} clocks\n")
            result = replay_capture({"module": capture["module"], "designRevision": capture["designRevision"],
                                     "clocks": capture["clocks"], "signals": capture["signals"], "simulator": simulator,
                                     "coverage": coverage, "reset": capture["request"].get("controls", {}).get("reset", [])},
                                    emit=limited_log, directory=directory)
            if report["build"] not in (None, result["build"]):
                raise RuntimeError("The RTL build changed during comparison. Rerun the test.")
            report.update(build=result["build"], outputs=result["outputs"])
            if result["mismatch"]:
                return {**report, "status": "mismatch", "mismatch": {**result["mismatch"], "capture": capture["id"]}}
            if result["lineCoverage"]:
                report["lineCoverage"].append(result["lineCoverage"])
            report["samples"] += result["clocks"]
            report["checked"] += 1
    except (KeyError, ValueError, TypeError, OSError, RuntimeError) as error:
        return {**report, "status": "error", "detail": (str(error) or "RTL check failed")[:2000]}
    return report


def run_case(job, payload, on_clock, directory):
    """Run one sweep case and keep its outcome, not its signals."""
    from app.services.script_worker import execute
    result = execute({**payload, "case": job["case"]}, on_clock)
    captures = result["captures"]
    metrics = {key: value for key, value in result["metadata"].items() if key != "runs"}
    row = {"status": "pass" if result["pass"] else "fail" if result["failureKind"] == "assertion" else "error",
           "error": result["error"] and result["error"][-2000:], "metrics": metrics, "clocks": result["clocks"],
           "captureHash": capture_digest(captures) if captures else None}
    if job.get("simulator") and captures:
        row["rtl"] = replay_all(captures, job["simulator"], job.get("coverage", False), directory)
    return row


def main(directory):
    end_with_parent()
    if hasattr(os, "nice"):
        with contextlib.suppress(OSError):
            os.nice(10)  # The editor comes first. Windows sets the priority when the process starts.
    job = json.loads((directory / "job.json").read_text(encoding="utf-8"))
    payload = json.loads(Path(job["payload"]).read_text(encoding="utf-8"))
    position = directory / "progress"
    os.environ[job_progress.VARIABLE] = str(position)
    scratch = directory / "work"
    scratch.mkdir(exist_ok=True)
    os.chdir(scratch)
    if job["kind"] == "rtl":
        from app.services.cosim import replay_capture
        try:
            result = {"result": replay_capture(payload, emit=limited_log, directory=scratch)}
        except (KeyError, ValueError, TypeError, OSError, RuntimeError) as error:
            result = {"error": str(error) or "RTL check failed"}
    else:
        on_clock = job_progress.Progress(position)
        if job["kind"] == "case":
            result = run_case(job, payload, on_clock, scratch)
        else:
            from app.services.script_worker import execute
            result = execute(payload, on_clock)
    # The queue reads the result only after this process exits, so a partial file is never used.
    (directory / "result.json").write_text(json.dumps(result, allow_nan=False), encoding="utf-8")


if __name__ == "__main__":
    # A relative temporary directory would follow the change of directory below.
    main(Path(sys.argv[1]).resolve())
    sys.stdout.flush()
    with contextlib.suppress(Exception):
        kill_descendants()  # While this process is still their parent. The queue looks for the others.
    os._exit(0)  # Threads that a script left behind must not keep the worker alive.
