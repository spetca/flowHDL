"""Trusted, process-isolated Python exploration. Not a security sandbox."""
import contextlib
from copy import deepcopy
import dataclasses
import datetime
import decimal
import inspect
import io
import json
import linecache
from pathlib import Path
import sys
import traceback
import uuid

from flow_compiler.design_identity import design_revision
from flow_compiler.experiments import describe_channels
from flow_compiler.hardware_faults import HardwareFault
from flow_compiler.ir_schema import IRValidationError, normalize_and_validate_ir
from flow_compiler.simulation import interpret_signals, simulate_batch, simulate_experiment

from flow_client import Client, FlowError, plot as make_plot
from flow_runtime.sweeps import Sweep, SweepPlan


class Console(io.StringIO):
    def write(self, value):
        if self.tell() + len(value) > 65536:
            raise ValueError("Script console exceeds 64 KiB")
        return super().write(value)


def _plain(value):
    """What a test may report besides JSON types."""
    if isinstance(value, datetime.date):
        return value.isoformat()
    if isinstance(value, (decimal.Decimal, uuid.UUID)):
        return str(value)
    if dataclasses.is_dataclass(value) and not isinstance(value, type):
        return dataclasses.asdict(value)
    raise TypeError(f"Object of type {type(value).__name__} is not JSON serializable")


def _json(value):
    """What a client of the HTTP interface would receive. Scripts never share objects with the simulator."""
    return json.loads(json.dumps(value, default=_plain))


def _run_legacy_test(data, on_clock=None):
    """Compatibility adapter for saved inputs/verify scripts."""
    import numpy as np

    def failed(error, **details):
        return {"success": True, "pass": False, "error": error, "clocks": 0, "signals": {}, "metadata": None, **details}

    try:
        namespace = {"__builtins__": __builtins__, "np": np, "numpy": np}
        exec(compile(data["script"], "<testbench>", "exec"), namespace)
    except Exception as error:
        return failed(f"Script error: {error}")
    inputs = namespace.get("inputs")
    if not isinstance(inputs, dict):
        return failed("Script must define 'inputs' as a dict")

    try:
        # NumPy scalars need conversion, Python integers must stay exact.
        vectors = {str(k): [v.item() if isinstance(v, np.generic) else v for v in vs] for k, vs in inputs.items()}
        module, _ = normalize_and_validate_ir(data["module"], required_capability="hardwareSimulation")
        clocks = max(map(len, vectors.values()), default=1)
        run = simulate_batch({"module": module, "inputs": vectors, "clocks": clocks, "vcd": True}, normalized=True, on_clock=on_clock)
    except (ValueError, TypeError, HardwareFault) as error:
        return failed(str(error), failureKind=_failure_kind(error), **_diagnostics(error))
    signals = run["signals"]
    # Freeze the replay evidence before calling a potentially mutating verify().
    capture = {"id": "run-1", "module": data["module"], "clocks": clocks,
               "sequential": run["sequential"], "designRevision": design_revision(module),
               "probeManifest": run["probeManifest"], "channels": describe_channels(module),
               "signals": {key: list(map(str, values)) for key, values in signals.items()}}
    outcome = {"clocks": clocks, "signals": signals, "metadata": None, "plots": None,
               "vcd": run["vcd"], "stimulus": vectors, "captures": [capture]}

    metadata = plots = None
    verify = namespace.get("verify")
    if callable(verify):
        try:
            arguments = (signals, {}) if len(inspect.signature(verify).parameters) >= 2 else (signals,)
            result = verify(*arguments)
            if isinstance(result, dict):
                plots = result.pop("plots", None)  # extract plots; leave the rest as metadata
                metadata = result or None
        except AssertionError:
            return {"success": True, "pass": False, "failureKind": "assertion", "error": traceback.format_exc(), **outcome}
        except Exception:
            return {"success": True, "pass": False, "error": f"verify() error: {traceback.format_exc()}", **outcome}
    return {"success": True, "pass": True, "error": None, **outcome, "metadata": metadata, "plots": plots,
            "interpreted": interpret_signals(signals, module), "sequential": run["sequential"]}


def _diagnostics(error):
    if isinstance(error, IRValidationError):
        return {"diagnostics": [item.as_dict() for item in error.diagnostics]}
    return {"diagnostics": error.diagnostics} if isinstance(error, HardwareFault) else {}


def _failure_kind(error):
    """A failed assertion in the design is a failed check, like one in the script."""
    failure = error.response if isinstance(error, FlowError) else _diagnostics(error)
    codes = {item["code"] for item in failure.get("diagnostics", [])}
    return "assertion" if isinstance(error, AssertionError) or "E_ASSERTION" in codes else "execution"


def execute(payload, on_clock=None):
    """Run one script. ``case`` selects the values that sweep() returns.

    A script that calls sweep() without a case stops there and returns the plan of the sweep.
    """
    plots = []
    runs = []
    captures = []
    console = Console()
    linecache.cache["<flow-script>"] = (len(payload["script"]), None, payload["script"].splitlines(True), "<flow-script>")
    linecache.cache["<testbench>"] = (len(payload["script"]), None, payload["script"].splitlines(True), "<testbench>")
    if payload.get("legacy"):
        try:
            with contextlib.redirect_stdout(console), contextlib.redirect_stderr(console):
                result = _json(_run_legacy_test(payload, on_clock))
        except BaseException:
            result = {"success": True, "pass": False, "error": traceback.format_exc(limit=8), "signals": {}, "clocks": 0}
        result.update(console=console.getvalue())
        result.setdefault("captures", [])
        if payload.get("integerEncoding") == "decimal-string" and result["captures"]:
            # Keep old Python client responses numeric. The renderer already has
            # the exact trace in the capture, so avoid a second full waveform.
            result["integerEncoding"] = "decimal-string"
            result["signals"] = {}
            result["stimulus"] = {key: list(map(str, values)) for key, values in result["stimulus"].items()}
        if not result.get("pass"):
            result.setdefault("failureKind", "execution")
        return result

    class WorkerClient(Client):
        def _post(self, path, body):
            if len(runs) >= 100:
                raise ValueError("Script exceeds 100 hardware runs")
            if path != "/api/simulate/experiment":
                raise ValueError("Unsupported script operation")
            body = deepcopy(body)
            try:
                result = _json(simulate_experiment(body, on_clock=on_clock))
            except Exception as error:
                raise FlowError({"success": False, "error": str(error), **_diagnostics(error)}) from None
            runs.append({"clocks": result["clocks"], "designRevision": result["designRevision"]})
            # Persist physical identities so replay never needs a live vector session.
            probes = [{key: entry[key] for key in ("nodePath", "direction", "portId", "physicalHandle", "runtimeName")}
                      for entry in result.get("probeManifest", [])]
            captures.append({"probeManifest": probes, "id": f"run-{len(runs)}", "module": deepcopy(body["module"]), "request": body,
                **{key: deepcopy(result[key]) for key in ("clocks", "sequential", "designRevision", "signals", "channels", "vcd") if key in result}})
            return result

    def plot(*args, **kwargs):
        if len(plots) >= 16:
            raise ValueError("Script exceeds 16 plots")
        chart = make_plot(*args, **kwargs)
        plots.append(chart._specification)
        return chart

    metadata = {}
    sweep = Sweep(payload.get("case"))
    namespace = {"meta": metadata, "sweep": sweep, "__name__": "__flow_script__", "sim": WorkerClient().design(payload["module"]), "plot": plot}
    error = None
    failure_kind = None
    try:
        with contextlib.redirect_stdout(console), contextlib.redirect_stderr(console):
            exec(compile(payload["script"], "<flow-script>", "exec"), namespace)
    except SweepPlan:
        return {"success": True, "pass": False, "error": None, "sweep": sweep.plan, "clocks": 0, "signals": {},
                "plots": [], "metadata": {}, "console": console.getvalue(), "runs": [], "captures": []}
    except BaseException as exception:
        error = traceback.format_exc(limit=8)
        failure_kind = _failure_kind(exception)
    if payload.get("case") and sweep.plan is None and error is None:
        error, failure_kind = "The script did not call sweep() this time", "execution"
    try:
        metrics = namespace.get("meta")
        if not isinstance(metrics, dict) or not all(isinstance(key, str) for key in metrics):
            raise ValueError("meta must be a dictionary with string keys")
        encoded = json.dumps(metrics, allow_nan=False)
        if len(encoded) > 8192:
            raise ValueError("meta exceeds 8 KiB. Use plots for large arrays.")
        metadata = json.loads(encoded)
    except (ValueError, TypeError, OverflowError, RecursionError) as exc:
        metadata = {}
        if not error:
            error = f"Invalid meta. Use small JSON values. {exc}"
            failure_kind = "execution"
    return {"success": True, "pass": error is None, "error": error, "failureKind": failure_kind,
            "clocks": sum(run["clocks"] for run in runs), "signals": {}, "plots": plots,
            "metadata": {**metadata, "runs": len(runs)}, "console": console.getvalue(), "runs": runs, "captures": captures}
