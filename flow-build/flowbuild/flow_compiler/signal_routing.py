"""Wiring of the lossless complex-component and parallel-lane blocks."""
from flow_compiler.signals import port_format

ROUTING_KINDS = {"realImagToComplex", "complexToRealImag", "lanePack", "laneUnpack"}


def routing_assignments(node):
    """Return (output handle, input handle) pairs; no arithmetic or registers."""
    data = node["data"]
    inputs, outputs = data["inputPorts"], data["outputPorts"]
    kind = data["id"]

    def handles(port, component=None):
        lanes = port_format(port).lanes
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
        components = ("re", "im") if port_format(inputs[0]).complex else (None,)
        for component in components:
            source = [handle for port in inputs for handle in handles(port, component)]
            target = [handle for port in outputs for handle in handles(port, component)]
            result.extend(zip(target, source))
    return result
