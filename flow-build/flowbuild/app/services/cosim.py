"""Shared exported-RTL replay for the source CLI and recorded editor runs."""
import codecs
import hashlib
import json
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import time

from app.services.experiments import describe_channels
from app.services.design_identity import design_revision
from app.services.build_identity import compiler_identity, tool_identity
from app.services.hdl_generator.graph_utils import sanitize_identifier
from app.services.ir_schema import normalize_and_validate_ir
from app.services.rtl_coverage import line_coverage
from simulator_tools import SIMULATORS, inventory


def save(path, value):
    path.write_text(json.dumps(value, indent=2, allow_nan=False) + "\n", encoding="utf-8")


def compare(actual, expected, source):
    first = None
    for name in actual:
        for tick, (got, want) in enumerate(zip(actual[name], expected[name], strict=True), 1):
            if got != want:
                if first is None or tick < first["sample"]:
                    first = {"comparison": source, "port": name, "sample": tick,
                             "expected": want, "actual": got}
                break
    return first


def export_verilog(module: dict, tmp_path: Path) -> tuple[str, list[Path]]:
    """Write the same API export and source map for all RTL simulators."""
    from app import internal_client
    tmp_path.mkdir(parents=True, exist_ok=True)
    response = internal_client().post("/api/generate-hdl/", json={"module": module})
    if response.status_code != 200:
        raise ValueError(response.get_json())
    trace_files = []
    design_paths = []
    for file in response.get_json()["files"]:
        if file["filename"].endswith(".v"):
            path = tmp_path / file["filename"]
            if path.parent != tmp_path or path.exists():
                raise ValueError(f"Invalid or duplicate export path: {path}")
            path.write_text(file["content"])
            design_paths.append(path)
            trace_files.append({"name": path.name, "sha256": hashlib.sha256(path.read_bytes()).hexdigest(),
                                "trace": file.get("trace", [])})
    (tmp_path / "flow.rtlmap").write_text(json.dumps({"version": 1, "entries": trace_files}))
    if not design_paths:
        raise ValueError("API returned no Verilog files")
    top_name = sanitize_identifier(module.get("name", "flow_module")) + ".v"
    source = next((file["content"] for file in response.get_json()["files"]
                   if file["filename"] == top_name), "")
    top = re.search(r"(?m)^module\s+\\?([a-zA-Z_]\w*)\s*\(", source)
    if not top:
        raise ValueError(f"Cannot identify the top module in {top_name}")
    return top[1], design_paths


def cosimulate(module, inputs, ports, reset, directory, simulator, *, temporary=False, emit=None, capture_before=False, coverage=False):
    tools = inventory()
    if not tools["cocotb"]:
        raise RuntimeError("Run npm run setup from the Flow repository to install cocotb.")
    missing = tools["missing"][simulator]
    if missing:
        raise RuntimeError(f"{simulator} requires these tools on PATH: {', '.join(missing)}")
    top, files = export_verilog(module, directory.resolve())
    build = directory / "cosim"
    build.mkdir()
    signed = {p["name"]: c["signed"] for c in ports if c["role"] == "output" for p in c["physical"]}
    save(build / "vectors.json", {"inputs": inputs, "outputs": signed, "reset": reset, "captureBefore": capture_before})
    log = build / "simulator.log"
    command = [sys.executable, "-u", Path(__file__).with_name("flow_cocotb.py").resolve(), simulator, top]
    if coverage and simulator == "verilator":
        command.append("--coverage-line")
    command.extend(files)
    with log.open("wb") as stream, log.open("rb") as reader:
        with subprocess.Popen(command, cwd=build, stdout=stream, stderr=subprocess.STDOUT) as result:
            deadline = time.monotonic() + 300
            decoder = codecs.getincrementaldecoder("utf-8")("replace")
            def flush_log():
                if emit:
                    while chunk := reader.read(8192):
                        emit(decoder.decode(chunk))
            try:
                while result.poll() is None:
                    flush_log()
                    if time.monotonic() >= deadline:
                        raise subprocess.TimeoutExpired(command, 300)
                    time.sleep(0.1)
                flush_log()
            finally:
                if result.poll() is None:
                    result.kill()
    if result.returncode:
        if temporary:
            tail = log.read_text(errors="replace").splitlines()[-8:]
            raise RuntimeError(f"{simulator} co-simulation failed. " + " ".join(tail)[-1000:])
        raise RuntimeError(f"{simulator} co-simulation failed. See {log}")
    traces = json.loads((build / "trace.json").read_text(encoding="utf-8"))
    if traces.keys() != signed.keys() or any(len(row) != len(reset) for row in traces.values()):
        raise ValueError("Incomplete cocotb trace")
    return traces


def replay_capture(payload, emit=None):
    """Compare the exact recorded physical samples, without executing any saved Python."""
    simulator = payload.get("simulator")
    if simulator not in SIMULATORS:
        raise ValueError("Choose Icarus Verilog, Verilator or QuestaSim")
    collect = payload.get("coverage", simulator == "verilator")
    if not isinstance(collect, bool):
        raise ValueError("coverage must be a boolean")
    clocks = payload.get("clocks")
    if type(clocks) is not int or not 1 <= clocks <= 100000:
        raise ValueError("Invalid capture length")
    reset = payload.get("reset")
    if not isinstance(reset, list) or len(reset) > clocks or any(type(v) is not bool for v in reset):
        raise ValueError("Invalid capture reset sequence")
    module, _ = normalize_and_validate_ir(payload["module"])
    recorded = payload.get("designRevision")
    if recorded != design_revision(module):
        # Earlier captures included layout. Verify those against the original full document.
        legacy = hashlib.sha256(json.dumps(module, sort_keys=True, separators=(",", ":")).encode()).hexdigest()
        if recorded != "sha256:" + legacy:
            raise ValueError("The recorded design does not match the capture. Run the test again.")
    ports = [c for c in describe_channels(module) if c["role"] != "internal"]
    inputs, expected = {}, {}
    for channel in ports:
        for pin in channel["physical"]:
            name = pin["name"]
            samples = payload["signals"].get(name)
            if not isinstance(samples, list) or len(samples) != clocks or not all(
                    isinstance(v, str) and re.fullmatch(r"-?[0-9]+", v) for v in samples):
                raise ValueError(f"Invalid or missing capture for {name}")
            target = inputs if channel["role"] == "input" else expected
            target[name] = list(map(int, samples))
    if not expected:
        raise ValueError("The capture has no outputs to compare")
    with tempfile.TemporaryDirectory(prefix="flow-cosim-") as tmp:
        rtl = cosimulate(module, inputs, ports, reset + [False]*(clocks-len(reset)), Path(tmp),
                         simulator, temporary=True, emit=emit, coverage=collect)
        entries = json.loads((Path(tmp) / "flow.rtlmap").read_text())["entries"]
        build = {**compiler_identity(), "tool": tool_identity(simulator),
                 "files": {entry["name"]: entry["sha256"] for entry in entries}}
        coverage = line_coverage(Path(tmp)) if collect and simulator == "verilator" else None
    mismatch = compare(rtl, expected, "rtl_vs_capture")
    if mismatch:
        # Preserve wide integers through JSON.parse in the renderer.
        for key in ("actual", "expected"):
            mismatch[key] = str(mismatch[key])
    return {"build": build, "simulator": simulator, "clocks": clocks, "outputs": len(expected),
            "lineCoverage": coverage, "rtlMatches": mismatch is None, "mismatch": mismatch}
