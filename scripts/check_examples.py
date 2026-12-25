"""Run trusted, repository-owned Python benches and replay every capture in Icarus."""
import json
import subprocess
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "flow-build/flowbuild"))
from app.routes.scripts import execute_worker
from app.services.cosim import replay_capture
from app.services.job_queue import get_queue


def check(module, script):
    legacy = script.splitlines()[0] != "# flow:script-v1"
    payload = {"module": module, "script": script, "legacy": legacy}
    result, status = execute_worker(payload, timeout=120)
    if status == 200 and "sweep" in result:
        return check_sweep(payload, result["sweep"])
    if status != 200 or not result.get("pass"):
        raise AssertionError(result.get("error") or f"Worker status {status}")
    captures = result["captures"]
    if not captures:
        raise AssertionError("Testbench finished without running hardware")
    for capture in captures:
        reset = capture.get("request", {}).get("controls", {}).get("reset", [])
        report = replay_capture({**capture, "reset": reset, "simulator": "icarus"})
        if not report["rtlMatches"]:
            raise AssertionError(report["mismatch"])
    return result["clocks"]


def check_sweep(payload, plan):
    sweep = get_queue().submit_sweep(payload, plan, simulator="icarus")
    while sweep.state != "done":
        time.sleep(0.1)
    for row in sweep.rows:
        if row["status"] != "pass" or row.get("rtl", {}).get("status") != "match":
            raise AssertionError(f"Case {row['values']}: {row['error'] or row.get('rtl')}")
    if len(sweep.rows) != plan["total"]:
        raise AssertionError("The sweep is incomplete")
    return sum(row["clocks"] for row in sweep.rows)


def main():
    files = sorted((ROOT / "flow-hdl/public/coreModules").glob("*.json"))
    files.extend(sorted((ROOT / "flow-hdl/public/ip").glob("*.json")))
    files.append(ROOT / "site/media/frequency_translator.flow")
    total = failures = 0
    for path in files:
        module = json.loads(path.read_text(encoding="utf-8"))
        tests = module.get("tests", [])
        if path.suffix == ".flow":
            module = json.loads(subprocess.check_output(
                ["node", ROOT / "scripts/project_ir.mjs", path], text=True))
        for test in tests:
            total += 1
            label = f"{path.stem}/{test['name']}"
            try:
                clocks = check(module, test["script"])
                print(label, "PASS", clocks, flush=True)
            except Exception as exc:
                failures += 1
                print(label, "FAIL", exc, flush=True)
    print(f"{total - failures}/{total} testbenches passed")
    return int(failures > 0 or total < 53)


if __name__ == "__main__":
    sys.exit(main())
