"""Run in a separate process so simulator output cannot corrupt the verifier's JSON."""
import json
from pathlib import Path
import sys

import cocotb
from cocotb.triggers import ReadOnly, Timer

from job_progress import from_environment


@cocotb.test()
async def replay_vectors(dut):
    job = json.loads(Path("vectors.json").read_text(encoding="utf-8"))
    inputs = [(dut[name], values) for name, values in job["inputs"].items()]
    outputs = {name: dut[name] for name in job["outputs"]}
    traces = {name: [] for name in outputs}
    before = {name: [] for name in outputs} if job.get("captureBefore") else None

    def capture(traces, sample):
        for name, port in outputs.items():
            value = port.value
            if not value.is_resolvable:
                raise ValueError(f"Unresolved {name} at sample {sample}: {value}")
            raw = int(value)
            if job["outputs"][name] and raw >= 1 << (len(port)-1):
                raw -= 1 << len(port)
            traces[name].append(raw)

    clock = getattr(dut, "clk", None)
    reset = getattr(dut, "rst", None)
    on_clock = from_environment()
    for sample, rst in enumerate(job["reset"], 1):
        if clock is not None:
            clock.value = 0
        if reset is not None:
            reset.value = int(rst)
        for port, values in inputs:
            port.value = values[sample-1] % (1 << len(port))
        if before is not None:
            await Timer(4, unit="ns")
            await ReadOnly()
            capture(before, sample)
            await Timer(1, unit="ns")
        else:
            await Timer(5, unit="ns")
        if clock is not None:
            clock.value = 1
        await ReadOnly()
        capture(traces, sample)
        if on_clock:
            on_clock(sample, len(job["reset"]))
        await Timer(5, unit="ns")
    if before is not None:
        Path("before.json").write_text(json.dumps(before), encoding="utf-8")
    Path("trace.json").write_text(json.dumps(traces), encoding="utf-8")


if __name__ == "__main__":
    import os
    from cocotb_tools import runner as cocotb_runner
    from cocotb_tools.check_results import get_results

    simulator, top, *files = sys.argv[1:]
    build_args = ["-Wno-fatal"] if simulator == "verilator" else []
    if files[:1] == ["--coverage-line"]:
        build_args.append(files.pop(0))
    # Flow's queue counts the threads of a Verilator build as workers.
    if jobs := os.environ.get("FLOW_BUILD_JOBS"):
        cocotb_runner.MAX_PARALLEL_BUILD_JOBS = int(jobs)
    runner = cocotb_runner.get_runner(simulator)
    runner.build(sources=[Path(f) for f in files], hdl_toplevel=top,
                 build_dir=Path.cwd(), timescale=("1ns", "1ps"),
                 build_args=build_args)
    result = runner.test(hdl_toplevel=top, test_module="flow_cocotb",
                         hdl_toplevel_lang="verilog", build_dir=Path.cwd())
    if get_results(result) != (1, 0):
        raise RuntimeError("cocotb did not complete the vector replay")
