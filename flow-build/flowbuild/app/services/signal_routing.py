"""Lossless complex-component and ordered parallel-lane wiring contracts."""

from copy import deepcopy

ROUTING_KINDS = {"realImagToComplex", "complexToRealImag", "lanePack", "laneUnpack"}


def validate_signal_routing(data):
    kind = data.get("id")
    if kind not in ROUTING_KINDS:
        return None
    inputs, outputs = data.get("inputPorts", []), data.get("outputPorts", [])
    params = data.get("params", [])
    if not isinstance(params, list):
        return "Routing parameters must be an array"
    count = next((p.get("value") for p in params if isinstance(p, dict) and p.get("id") == "count"), 2)
    if type(count) is not int or not 2 <= count <= 32:
        return "Lane group count must be an integer between 2 and 32"
    expected_counts = {
        "realImagToComplex": (2, 1), "complexToRealImag": (1, 2),
        "lanePack": (count, 1), "laneUnpack": (1, count),
    }
    if (len(inputs), len(outputs)) != expected_counts[kind]:
        return f"{kind} requires input/output counts {expected_counts[kind]}"
    signals = [p["signal"] for p in inputs + outputs]
    base = deepcopy(signals[0])
    if kind in {"realImagToComplex", "complexToRealImag"}:
        expected_in = "real" if kind == "realImagToComplex" else "complex"
        expected_out = "complex" if kind == "realImagToComplex" else "real"
        for collection, expected in ((inputs, expected_in), (outputs, expected_out)):
            for port in collection:
                signal = deepcopy(port["signal"])
                if signal["type"]["complexity"] != expected:
                    return f"{kind} requires {expected} signals on this side"
                signal["type"]["complexity"] = base["type"]["complexity"]
                if signal != base:
                    return "Complex pack/split requires identical component formats and lane counts"
    else:
        for signal in signals:
            normalized = deepcopy(signal)
            normalized["timing"]["samplesPerCycle"] = base["timing"]["samplesPerCycle"]
            if normalized != base:
                return "Lane pack/split requires identical component formats, complexity, and timing"
        in_lanes = [p["signal"]["timing"]["samplesPerCycle"] for p in inputs]
        out_lanes = [p["signal"]["timing"]["samplesPerCycle"] for p in outputs]
        if sum(in_lanes) != sum(out_lanes):
            return "Lane pack/split must preserve the total lane count"
        if kind == "laneUnpack" and len(set(out_lanes)) != 1:
            return "Lane unpack requires equal output group sizes"
    return None


def routing_assignments(node):
    """Return (output handle, input handle) pairs; no arithmetic or registers."""
    data = node["data"]
    inputs, outputs = data["inputPorts"], data["outputPorts"]
    kind = data["id"]

    def handles(port, component=None):
        lanes = port["signal"]["timing"]["samplesPerCycle"]
        suffix = f"_{component}" if component else ""
        return [f"{port['id']}{suffix}" + (f"_{i}" if lanes > 1 else "") for i in range(lanes)]

    result = []
    if kind == "realImagToComplex":
        for port, component in zip(inputs, ("re", "im")):
            result.extend(zip(handles(outputs[0], component), handles(port)))
    elif kind == "complexToRealImag":
        for port, component in zip(outputs, ("re", "im")):
            result.extend(zip(handles(port), handles(inputs[0], component)))
    else:
        components = ("re", "im") if inputs[0]["signal"]["type"]["complexity"] == "complex" else (None,)
        for component in components:
            source = [handle for port in inputs for handle in handles(port, component)]
            target = [handle for port in outputs for handle in handles(port, component)]
            result.extend(zip(target, source))
    return result
