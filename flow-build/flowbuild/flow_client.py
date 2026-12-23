"""Small headless Flow client. No simulator or backend imports; stdlib-only transport.

Set PYTHONPATH to flow-build/flowbuild until the client is separately packaged.
"""
from copy import deepcopy
from fractions import Fraction
import json
import math
import re
import sys
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import ProxyHandler, Request, build_opener, urlopen


class FlowError(RuntimeError):
    def __init__(self, response):
        self.response = response
        super().__init__(response.get("error", "Flow request failed"))


def _encode(value):
    """NumPy arrays/scalars are accepted without imposing a NumPy dependency."""
    if hasattr(value, "tolist"):
        return _encode(value.tolist())
    if isinstance(value, bool):
        return value
    if isinstance(value, int):
        return str(value)
    if isinstance(value, complex):
        return {"re": _encode(value.real), "im": _encode(value.imag)}
    if isinstance(value, dict):
        return {key: _encode(item) for key, item in value.items()}
    if isinstance(value, (tuple, list)):
        return [_encode(item) for item in value]
    return value


class SignalTrace:
    """Exact component arrays. Scalar: samples; parallel: samples × lanes.

    `raw_real`/`raw_imag` contain integers; `real`/`imag` contain exact Fractions
    in signal units. Convert explicitly to float arrays for numerical plotting.
    """
    def __init__(self, channel, signals, *, sequential=True, revision=""):
        self.channel = deepcopy(channel)
        self._signals = signals
        self.sequential = sequential
        self.design_revision = revision

    def _component(self, component, scaled=False):
        ports = sorted((port for port in self.channel["physical"]
                        if port["component"] == component), key=lambda port: port["lane"] or 0)
        if not ports:
            raise ValueError("This signal has no imaginary component")
        scale = 1 << self.channel["fractionBits"]
        arrays = [tuple(Fraction(value, scale) if scaled else value
                        for value in self._signals[port["name"]]) for port in ports]
        return arrays[0] if self.channel["lanes"] == 1 else tuple(zip(*arrays))

    @property
    def raw_real(self):
        return self._component("re" if self.channel["complex"] else None)

    @property
    def raw_imag(self):
        return self._component("im")

    @property
    def real(self):
        return self._component("re" if self.channel["complex"] else None, scaled=True)

    @property
    def imag(self):
        return self._component("im", scaled=True)


class Run:
    def __init__(self, payload, request=None):
        if payload.get("experimentFormatVersion") != 1:
            raise FlowError({"error": "Unsupported experiment response version"})
        self.clocks = payload["clocks"]
        self.sample_phase = payload["samplePhase"]
        self.sequential = payload["sequential"]
        self.clock_edges = tuple(range(1, self.clocks + 1)) if self.sequential else None
        self.design_revision = payload["designRevision"]
        self.controls = deepcopy(payload["controls"])
        self.channels = deepcopy(payload["channels"])
        self.signals = {name: tuple(map(int, values)) for name, values in payload["signals"].items()}
        self.vcd = payload.get("vcd", {}).get("content")
        self._payload = deepcopy(payload)
        self._request = deepcopy(request)

    def save(self, directory, *, plots=(), script_path=None):
        """Save one hardware run into a new directory. Never overwrite an earlier run.

        Include optional Plot objects and a script snapshot explicitly. Dependencies
        and arbitrary files read/written by Python are not automatically collected.
        """
        files = {}
        result = deepcopy(self._payload)
        result.pop("vcd", None)
        if self.vcd is not None:
            files["run-1.vcd"] = self.vcd
            result["waveformFile"] = "run-1.vcd"
        files["results.json"] = json.dumps(result, allow_nan=False, indent=2)
        if self._request is not None:
            files["request.json"] = json.dumps(self._request, allow_nan=False, indent=2)
            files["design.ir.json"] = json.dumps(self._request["module"], allow_nan=False, indent=2)
        charts = [chart._specification for chart in plots]
        if charts:
            files["plots.flowplot"] = json.dumps({"format": "flow-plots", "formatVersion": 1, "plots": charts}, allow_nan=False)
        if script_path is not None:
            files["sim.py"] = Path(script_path).read_text(encoding="utf-8")
        manifest = {"format": "flow-script-run", "formatVersion": 1, "files": list(files),
                    "note": "One completed hardware capture; this does not assert script/check success. External dependencies are not bundled."}
        target = Path(directory)
        target.mkdir()  # Exclusive: existing directories are never reused.
        for name, content in files.items():
            (target / name).write_text(content, encoding="utf-8")
        (target / "manifest.json").write_text(json.dumps(manifest, indent=2), encoding="utf-8")
        return target

    def __getitem__(self, name):
        matches = [channel for channel in self.channels if channel["id"] == name]
        if not matches:
            matches = [channel for channel in self.channels if channel["role"] != "internal" and channel["name"] == name]
        if len(matches) != 1:
            raise KeyError(f"Unknown or ambiguous signal {name!r}; choose a stable ID from run.channels")
        return SignalTrace(matches[0], self.signals, sequential=self.sequential, revision=self.design_revision)


class Plot:
    """Static native-chart artifact. Saving never executes code or overwrites by default."""
    def __init__(self, specification):
        self._specification = deepcopy(specification)

    def save(self, path, *, overwrite=False):
        document = {"format": "flow-plots", "formatVersion": 1, "plots": [self._specification]}
        with Path(path).open("w" if overwrite else "x", encoding="utf-8") as output:
            json.dump(document, output, allow_nan=False)


def plot(values, *, x=None, title="Signal plot", label="value", units="signal", kind="line",
         xlabel=None, ylabel=None, xlim=None, ylim=None, stem_base=0):
    """Create a native Flow plot from captured hardware or a computed 1-D array.

    A mapping of labels to real arrays overlays named series on the same axes.
    A series may specify its own coordinates and style, for example
    {"Response": {"data": gain, "x": frequencies, "kind": "line"}}.
    xlim/ylim change the visible bounds, not sample coordinates. Use stem_base="min"
    for spectra whose stems should rise from the bottom of the visible Y axis.
    """
    if units not in ("raw", "signal") or kind not in ("line", "stem", "scatter"):
        raise ValueError("Unsupported plot units or type")
    options = {}
    for name, limits in [('xlim', xlim), ('ylim', ylim)]:
        if limits is not None:
            if (not isinstance(limits, (list, tuple)) or len(limits) != 2
                    or any(isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(v)
                           or abs(v) > sys.float_info.max / 4 for v in limits) or limits[0] >= limits[1]):
                raise ValueError(f'{name} requires two finite increasing bounds')
            options[name] = list(limits)
    for name, value in [('xlabel', xlabel), ('ylabel', ylabel)]:
        if value is not None and (not isinstance(value, str) or len(value) > 2000):
            raise ValueError(f'Invalid {name}')
    if stem_base != 'min' and (isinstance(stem_base, bool) or not isinstance(stem_base, (int, float))
                               or not math.isfinite(stem_base) or abs(stem_base) > sys.float_info.max / 4):
        raise ValueError('stem_base must be a finite number or "min"')
    if stem_base != 0:
        options['stemBase'] = stem_base
    series = []
    provenance = "Computed analysis · not a hardware capture"
    default_xlabel = "X" if x is not None else "Sample index"
    if isinstance(values, SignalTrace):
        channel = values.channel
        provenance = f"Captured HDL run · {values.design_revision} · static snapshot"
        components = [("re" if channel["complex"] else "", values.real if units == "signal" else values.raw_real)]
        if channel["complex"]:
            components.append(("im", values.imag if units == "signal" else values.raw_imag))
        for component, samples in components:
            lanes = list(zip(*samples)) if channel["lanes"] > 1 else [samples]
            for lane, data in enumerate(lanes):
                name = channel["name"] + (f".{component}" if component else "") + (f" [lane {lane}]" if channel["lanes"] > 1 else "")
                series.append({"label": name, "data": list(data)})
        if x is None:
            x = range(1 if values.sequential else 0, len(series[0]["data"]) + (1 if values.sequential else 0))
            default_xlabel = "Clock edge (post-edge)" if values.sequential else "Sample index"
    elif isinstance(values, dict):
        if not 1 <= len(values) <= 32 or any(not isinstance(name, str) or len(name) > 2000 for name in values):
            raise ValueError('Plot mapping requires 1–32 named series')
        for name, samples in values.items():
            item = {"label": name}
            if isinstance(samples, dict):
                if "data" not in samples or samples.keys() - {"data", "x", "kind"}:
                    raise ValueError("A plot series requires data and accepts optional x and kind")
                style = samples.get("kind", kind)
                if style not in ("line", "stem", "scatter"):
                    raise ValueError("Unsupported plot series type")
                item["seriesType"] = style
                if "x" in samples:
                    item["x"] = samples["x"]
                samples = samples["data"]
            item["data"] = samples.tolist() if hasattr(samples, "tolist") else list(samples)
            series.append(item)
    else:
        samples = values.tolist() if hasattr(values, "tolist") else list(values)
        if any(isinstance(value, complex) for value in samples):
            series = [{"label": f"{label}.{component}", "data": [getattr(complex(value), component) for value in samples]}
                      for component in ("real", "imag")]
        else:
            series = [{"label": label, "data": samples}]
    coordinates = list(x) if x is not None else None
    if len(series) > 32 or sum(len(item["data"]) for item in series) > 100000:
        raise ValueError("Plot exceeds 32 series or 100,000 points")
    for item in series:
        item["data"] = [float(value) for value in item["data"]]
        xs = item.get("x", coordinates)
        item["x"] = [float(value) for value in xs] if xs is not None else list(range(len(item["data"])))
        if not item["data"] or len(item["x"]) != len(item["data"]) or not all(math.isfinite(value) for value in item["data"] + item["x"]):
            raise ValueError("Plot requires finite nonempty X/Y arrays of equal length")
    return Plot({"type": kind, "title": title, "xlabel": xlabel if xlabel is not None else default_xlabel,
                 "ylabel": ylabel if ylabel is not None else "Raw integer" if units == "raw" else "Signal value", "series": series,
                 **options,
                 "provenance": provenance, "warning": "Plots use floating-point coordinates; retain the run for exact hardware values."})


class Client:
    """Supply the session token of a local backend you started for automation."""
    def __init__(self, base_url="http://127.0.0.1:3000", *, timeout=120, token=None):
        self.base_url = base_url.rstrip("/")
        self.timeout = timeout
        self._token = token

    def _post(self, path, payload):
        request = Request(self.base_url + path, data=json.dumps(payload, allow_nan=False).encode(),
                          headers={"Content-Type": "application/json"})
        send = urlopen
        if self._token is not None:
            if not re.fullmatch(r"http://(?:127\.0\.0\.1|localhost|\[::1\])(?::[0-9]{1,5})?", self.base_url):
                raise ValueError("Session tokens require a local Flow backend")
            if not self._token or any(c.isspace() for c in self._token):
                raise ValueError("Invalid session token")
            # Do not send credentials to a configured proxy or a redirect target.
            request.add_unredirected_header("Authorization", "Bearer " + self._token)
            send = build_opener(ProxyHandler({})).open
        try:
            with send(request, timeout=self.timeout) as response:
                result = json.load(response)
        except HTTPError as error:
            try:
                result = json.load(error)
            except (ValueError, UnicodeError):
                result = {"error": f"Flow HTTP {error.code}"}
            raise FlowError(result) from error
        if not result.get("success"):
            raise FlowError(result)
        return result

    def design(self, module):
        return Design(self, module)

    def open_ir(self, path):
        """Open exported semantic JSON, not a .flow editor project."""
        if Path(path).suffix == ".flow":
            raise ValueError("Use exported semantic IR JSON; .flow editor conversion is not yet supported")
        return self.design(json.loads(Path(path).read_text(encoding="utf-8")))


class Design:
    def __init__(self, client, module):
        if module.get("format") not in (None, "flow-ir"):
            raise ValueError("Expected semantic flow-ir, not an editor project")
        self._client = client
        self._module = deepcopy(module)

    def simulate(self, inputs=None, *, units="raw", clocks=None, start="fresh", reset=None, vcd=True, capture="all"):
        """Run a fresh generated-HDL instance. No implicit padding or latency trimming."""
        payload = {"experimentFormatVersion": 1, "module": self._module, "inputs": _encode(inputs if inputs is not None else {}),
                   "units": units, "start": start, "vcd": vcd}
        if capture != "all":
            payload["capture"] = capture
        if clocks is not None:
            payload["clocks"] = clocks
        if reset is not None:
            payload["controls"] = {"reset": reset.tolist() if hasattr(reset, "tolist") else list(reset)}
        return Run(self._client._post("/api/simulate/experiment", payload), request=payload)
