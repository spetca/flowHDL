"""Logical stimulus adapter for the existing generated-HDL batch runner."""
from fractions import Fraction
import math
from urllib.parse import quote

from app.services.ir_schema import normalize_and_validate_ir
from app.services.probe_manifest import build_probe_manifest


def describe_channels(module):
    groups = {}
    for probe in build_probe_manifest(module):
        nodes = module["graph"]["nodes"]
        for node_id in probe["nodePath"]:
            node = next(node for node in nodes if str(node["id"]) == node_id)
            nodes = node["data"].get("graph", {}).get("nodes", [])
        data = node["data"]
        ports = data["inputPorts" if probe["direction"] == "input" else "outputPorts"]
        port = next(port for port in ports if port["id"] == probe["portId"])
        key = "/".join([*("node/" + quote(part, safe="") for part in probe["nodePath"]),
                        "port", probe["direction"], quote(port["id"], safe="")])
        boundary = len(probe["nodePath"]) == 1 and data["id"] in ("inPort", "outPort")
        channel = groups.setdefault(key, {
            "id": key, "name": data.get("name", node["id"]) + ("/" + port["id"] if len(ports) > 1 else ""),
            "role": ("input" if data["id"] == "inPort" else "output") if boundary else "internal",
            "width": port["widthValue"], "signed": port.get("signed", True),
            "fractionBits": port.get("fractionBits", 0),
            "complex": port.get("dataType") == "complex", "lanes": port.get("parallelization", 1),
            "physical": [],
        })
        channel["physical"].append({"name": probe["runtimeName"], "component": probe["component"], "lane": probe["lane"]})
    return list(groups.values())


def _raw(value, channel, units):
    if isinstance(value, bool) or not isinstance(value, (int, float, str)):
        raise ValueError("Samples must be numbers or exact decimal integer strings")
    if isinstance(value, float) and (not math.isfinite(value) or abs(value) > 2**53 - 1):
        raise ValueError("Nonfinite or unsafe floating-point sample; use exact integers")
    if isinstance(value, str):
        if not value or not value.lstrip("+-").isascii() or not value.lstrip("+-").isdigit():
            raise ValueError("String samples must be decimal integers")
    number = Fraction(value)
    if units == "signal":
        number *= 2 ** channel["fractionBits"]
        result = round(number)  # Explicit nearest-even conversion, before range validation.
    elif number.denominator != 1:
        raise ValueError("Raw samples must be integral")
    else:
        result = int(number)
    width = channel["width"]
    low = -(1 << (width - 1)) if channel["signed"] else 0
    high = (1 << (width - int(channel["signed"]))) - 1
    if not low <= result <= high:
        raise ValueError(f"Sample {result} outside [{low}, {high}]")
    return result


def prepare_experiment(payload):
    if not isinstance(payload, dict) or "module" not in payload:
        raise ValueError("Missing module")
    if type(payload.get("experimentFormatVersion", 1)) is not int or payload.get("experimentFormatVersion", 1) != 1:
        raise ValueError("Unsupported experimentFormatVersion")
    unknown = set(payload) - {"module", "inputs", "units", "clocks", "start", "controls", "vcd", "capture", "experimentFormatVersion"}
    if unknown:
        raise ValueError(f"Unknown experiment options: {', '.join(sorted(unknown))}")
    if payload.get("capture", "all") not in ("all", "ports"):
        raise ValueError("capture must be 'all' or 'ports'")
    if type(payload.get("vcd", False)) is not bool:
        raise ValueError("vcd must be a boolean")
    module, _ = normalize_and_validate_ir(payload["module"])
    units = payload.get("units", "raw")
    if units not in ("raw", "signal"):
        raise ValueError("units must be raw or signal")
    if payload.get("start", "fresh") != "fresh":
        raise ValueError("Only start='fresh' is supported; continuation is not yet available")
    channels = describe_channels(module)
    if payload.get("capture") == "ports":
        channels = [ch for ch in channels if ch["role"] != "internal"]
    inputs = payload.get("inputs", {})
    if not isinstance(inputs, dict):
        raise ValueError("inputs must be an object keyed by logical input name or stable channel ID")
    remaining = dict(inputs)
    vectors = {}
    lengths = set()
    for channel in (item for item in channels if item["role"] == "input"):
        name, key = channel["name"], channel["id"]
        aliases = [item for item in channels if item["role"] == "input" and item["name"] == name]
        if name in remaining and len(aliases) > 1:
            raise ValueError(f"Ambiguous input {name!r}; use stable channel IDs")
        if key in remaining and name in remaining:
            raise ValueError(f"Input {name!r} was supplied twice")
        chosen = key if key in remaining else name
        if chosen not in remaining:
            raise ValueError(f"Missing input {name!r}")
        samples = remaining.pop(chosen)
        if not isinstance(samples, list) or not samples:
            raise ValueError(f"Input {name!r} must be a nonempty sample array")
        lengths.add(len(samples))
        for physical in channel["physical"]:
            values = []
            for sample in samples:
                if channel["lanes"] > 1:
                    if not isinstance(sample, list) or len(sample) != channel["lanes"]:
                        raise ValueError(f"Input {name!r} requires samples × {channel['lanes']} lanes")
                    sample = sample[physical["lane"]]
                if channel["complex"]:
                    if isinstance(sample, dict):
                        if set(sample) != {"re", "im"}:
                            raise ValueError("Complex samples require exactly re and im")
                        sample = sample[physical["component"]]
                    elif physical["component"] == "im":
                        # Still validate the real-only sample on the real component.
                        sample = 0
                values.append(_raw(sample, channel, units))
            vectors[physical["name"]] = values
    if remaining:
        raise ValueError(f"Unknown inputs: {', '.join(remaining)}")
    if len(lengths) > 1:
        raise ValueError("Input arrays must have equal sample counts; no implicit padding")
    clocks = payload.get("clocks", next(iter(lengths), None))
    if type(clocks) is not int or not 1 <= clocks <= 100000:
        raise ValueError("clocks must be an integer from 1 to 100000 (required for designs without inputs)")
    if lengths and clocks != next(iter(lengths)):
        raise ValueError("clocks must equal the input sample count")
    controls = payload.get("controls", {})
    if not isinstance(controls, dict) or set(controls) - {"reset"}:
        raise ValueError("controls may contain only reset")
    reset = controls.get("reset", [])
    if not isinstance(reset, list) or len(reset) > clocks or any(type(value) is not bool for value in reset):
        raise ValueError("reset must be a boolean array no longer than clocks")
    return {"module": module, "inputs": vectors, "clocks": clocks,
            "controls": controls, "vcd": payload.get("vcd", False)}, channels
