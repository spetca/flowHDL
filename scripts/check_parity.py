"""Compare Flow step snapshots, vector runs and both sides of each exported RTL edge."""
import json
import random
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'flow-build/flowbuild'))
from app import internal_client
from flow_runtime.cosim import cosimulate
from flow_compiler.library_generators import expand_library
from flow_compiler.experiments import describe_channels
from flow_compiler.ir_schema import normalize_and_validate_ir


def check(module, count=8, simulator="icarus"):
    module, _ = normalize_and_validate_ir(module)
    ports = [c for c in describe_channels(module) if c["role"] != "internal"]
    rng = random.Random(42)
    inputs = {}
    outputs = []
    for channel in ports:
        width = channel["width"]
        lo = -(1 << (width-1)) if channel["signed"] else 0
        hi = (1 << width) + lo - 1
        for port in channel["physical"]:
            name = port["name"]
            if channel["role"] == "output":
                outputs.append(name)
                continue
            values = [0, hi, lo, 1 if hi else lo] + [rng.randint(lo, hi) for _ in range(count)]
            # The UI replays clocks 0..2. Keep those inputs exactly representable
            # in JavaScript and exercise full-width extremes in the RTL checks.
            if max(abs(lo), abs(hi)) >= 2**53:
                values[1:3] = [7, -3 if lo < 0 else 3, hi, lo]
            if name in ("en", "enable", "clken"):
                values = [int(i % 5 != 2) for i in range(count)]
            inputs[name] = values[:count]
    if module["name"] == "fft":
        inputs["sync"] = [int(i in (0, 5)) for i in range(count)]
    if module["name"] == "check_logicalOr":
        # Toggle each input independently so a stale or swapped operand is visible.
        inputs["x0"][:4] = [1, 0, 0, 4]
        inputs["x1"][:4] = [2, 0, 8, 0]
    if module["name"] == "check_trueDualRAM":
        # Both ports write, but never on the same cycle.
        inputs["x4"] = [i % 2 for i in range(count)]
        inputs["x5"] = [1 - bit for bit in inputs["x4"]]
    if module["name"] == "check_assertion":
        inputs["x0"] = [value or 1 for value in inputs["x0"]]  # A zero would stop the run.
    if not outputs:
        raise AssertionError("No observable output")
    reset = [i == 4 for i in range(count)]
    client = internal_client()

    def run(route, **options):
        response = client.post("/api/simulate/"+route, json={"module": module, **options})
        if not response.is_json or not response.json.get("success"):
            raise RuntimeError(str(response.json)[:350])
        return response.json

    def compare(source, i, name, actual, expected):
        if actual != expected:
            raise AssertionError(f"{source} sample {i} {name}: {actual} != {expected}")

    batches = {phase: run("batch", inputs=inputs, clocks=count, controls={"reset": reset},
                        samplePhase=phase)["signals"] for phase in ("pre_edge", "post_edge")}
    state = {}
    sessions = []
    for i in range(count):
        tick = run("amaranth", inputs={k: v[i] for k, v in inputs.items()}, reset=reset[i], clocks=1, **state)
        state = {"sessionState": tick["sessionState"]}
        sessions.append(state)
        compare("step", i, "phases", [step["phase"] for step in tick["steps"]], list(batches))
        for step in tick["steps"]:
            phase = step["phase"]
            for name, values in batches[phase].items():
                compare("step "+phase, i, name, step["signals"][name], values[i])
    # Real renderer transport, once per design to avoid spawning Node per clock.
    through_js = subprocess.check_output(
        ["node", "-e", "process.stdout.write(JSON.stringify(JSON.parse(require('node:fs').readFileSync(0, 'utf8'))))"],
        input=json.dumps(sessions), text=True)
    if json.loads(through_js) != sessions:
        raise AssertionError("JavaScript JSON round trip changed register or memory state")
    with tempfile.TemporaryDirectory() as work:
        after = cosimulate(module, inputs, ports, reset, Path(work), simulator, temporary=True, capture_before=True)
        before = json.loads((Path(work)/"cosim/before.json").read_text())
        for phase, rtl in (("pre_edge", before),("post_edge", after)):
            for name in outputs:
                for i in range(count):
                    compare("RTL "+phase, i, name, rtl[name][i], batches[phase][name][i])
    if not tick["sequential"]:
        for name in outputs:
            compare("combinational output", "all", name, before[name], after[name])
    if module["name"] == "check_logicalOr":
        expected = [a | b for a, b in zip(inputs["x0"], inputs["x1"])]
        for phase, trace in (("pre_edge", before), ("post_edge", after)):
            compare("bitwise OR", "all", phase, trace["y0"], expected)
    return {
        "inputs": inputs, "reset": reset, "channels": ports,
        "signals": len(batches["pre_edge"]), "sequential": tick["sequential"],
        "pre_edge": before, "post_edge": after,
    }


def main():
    primitives = json.loads(subprocess.check_output(
        ["node", str(ROOT / "scripts/primitive_cases.mjs")], text=True))
    examples = {f.stem: json.loads(f.read_text(encoding="utf-8"))
                for folder in ("coreModules", "ip")
                for f in sorted((ROOT / "flow-hdl/public" / folder).glob("*.json"))}
    if len(primitives) < 35 or len(examples) < 36:
        raise RuntimeError("Incomplete block or example inventory")
    cases = {**primitives, **examples}
    if len(cases) != len(primitives) + len(examples):
        raise RuntimeError("Duplicated parity case name")
    grouped = {
        "fft_grouped": ("fft", {"points":4}),
        "fft_grouped_reversed": ("fft", {"points":4, "outputOrder":"bit_reversed"}),
        "lms_grouped": ("lms", {"complex":True, "taps":2}),
    }
    for name, (kind, options) in grouped.items():
        cases[name] = expand_library({"generatorId":"flow."+kind, "generatorVersion":"1.0.0",
                                      "parameters":{**options, "splitOutput":False}})["module"]
    pipelines = {
        "fft": {"points":8},
        "lms": {"complex":True, "taps":2},
        "reciprocal": {"iterations":2},
        "booth_multiplier": {"multiplierBits":9},
        "csd_multiplier": {"constant":-53},
        "carry_save_adder": {"operands":7},
        "ripple_carry_adder": {"width":13},
    }
    for kind, options in pipelines.items():
        cases["pipeline_"+kind] = expand_library({"generatorId":"flow."+kind, "generatorVersion":"1.0.0",
                                      "parameters":{**options, "pipelined":True}})["module"]
    failed = 0
    for name, module in cases.items():
        try:
            data = check(module, count=48 if name.startswith("pipeline_") else 24 if name in grouped else 8)
            print(name, "PASS", len(data["pre_edge"]), data["signals"], flush=True)
            if len(sys.argv) > 1:
                directory = Path(sys.argv[1])
                directory.mkdir(parents=True, exist_ok=True)
                (directory / (name+".json")).write_text(json.dumps(dict(data, module=module)))
        except Exception as exc:
            failed += 1
            print(name, "FAIL", str(exc)[:600], flush=True)
    print(f"{len(cases)-failed}/{len(cases)} designs passed")
    return int(failed != 0)


if __name__ == "__main__":
    sys.exit(main())
