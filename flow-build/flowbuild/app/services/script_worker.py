"""Trusted, process-isolated Python exploration. Not a security sandbox."""
import contextlib
from copy import deepcopy
import io
import json
import linecache
from pathlib import Path
import sys
import traceback

from flow_client import Client, FlowError, plot as make_plot


class Console(io.StringIO):
    def write(self, value):
        if self.tell() + len(value) > 65536:
            raise ValueError("Script console exceeds 64 KiB")
        return super().write(value)


def execute(payload):
    from app import create_app
    from app.routes.simulate import run_experiment

    plots = []
    runs = []
    captures = []
    console = Console()
    linecache.cache["<flow-script>"] = (len(payload["script"]), None, payload["script"].splitlines(True), "<flow-script>")
    linecache.cache["<testbench>"] = (len(payload["script"]), None, payload["script"].splitlines(True), "<testbench>")
    if payload.get("legacy"):
        from app.routes.simulate import run_legacy_test
        try:
            with create_app().app_context(), contextlib.redirect_stdout(console), contextlib.redirect_stderr(console):
                response, status = run_legacy_test(payload)
            result = response.get_json()
            if status != 200:
                result.update(success=True, **{"pass": False})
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
            response, status = run_experiment(body)
            result = response.get_json()
            if status != 200:
                raise FlowError(result)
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
    namespace = {"meta": metadata, "__name__": "__flow_script__", "sim": WorkerClient().design(payload["module"]), "plot": plot}
    error = None
    failure_kind = None
    try:
        with create_app().app_context(), contextlib.redirect_stdout(console), contextlib.redirect_stderr(console):
            exec(compile(payload["script"], "<flow-script>", "exec"), namespace)
    except BaseException as exception:
        error = traceback.format_exc(limit=8)
        failure_kind = "assertion" if isinstance(exception, AssertionError) else "execution"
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


if __name__ == "__main__":
    payload = json.load(sys.stdin)
    result = execute(payload)
    Path(sys.argv[1]).write_text(json.dumps(result, allow_nan=False), encoding="utf-8")
