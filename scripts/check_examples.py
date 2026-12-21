"""Run trusted, repository-owned Python benches and replay every capture in Icarus."""
import hashlib
import json
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "flow-build/flowbuild"))
from app.routes.scripts import execute_worker
from app.services.cosim import replay_capture
from app.services.ir_schema import normalize_and_validate_ir


def check(module, script):
    legacy = script.splitlines()[0] != "# flow:script-v1"
    result, status = execute_worker({"module": module, "script": script, "legacy": legacy}, timeout=120)
    if status != 200 or not result.get("pass"):
        raise AssertionError(result.get("error") or f"Worker status {status}")
    captures = result["captures"]
    if legacy:
        # The inputs/verify adapter records integer samples directly on the result.
        ir, _ = normalize_and_validate_ir(module)
        encoded = json.dumps(ir, sort_keys=True, separators=(",", ":")).encode()
        captures = [{
            "module": module, "clocks": result["clocks"],
            "designRevision": "sha256:" + hashlib.sha256(encoded).hexdigest(),
            "signals": {key: list(map(str, values)) for key, values in result["signals"].items()},
        }]
    if not captures:
        raise AssertionError("Testbench finished without running hardware")
    for capture in captures:
        reset = capture.get("request", {}).get("controls", {}).get("reset", [])
        report = replay_capture({**capture, "reset": reset, "simulator": "icarus"})
        if not report["rtlMatches"]:
            raise AssertionError(report["mismatch"])
    return result["clocks"]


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
