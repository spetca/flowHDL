"""Version the hardware in a validated graph independently of the canvas."""
from hashlib import sha256
import json

from flow_compiler.signals import port_format, to_old_fields


def _stated_ports(ports):
    """State formats as files did before 0.8, so that results saved then still match their design."""
    return [{**port, **to_old_fields(port_format(port))} for port in ports]


def _digest(value):
    return "sha256:" + sha256(json.dumps(value, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


def _graph(graph):
    nodes = []
    for node in graph["nodes"]:
        data = node["data"]
        hardware = {key: data[key] for key in (
            "id", "name", "combinatorial", "inputPorts", "outputPorts", "params", "libraryLink"
        ) if key in data}
        if data.get("graph") is not None:
            hardware["graph"] = _graph(data["graph"])
        for ports in ("inputPorts", "outputPorts"):
            if ports in hardware:
                hardware[ports] = _stated_ports(hardware[ports])
        nodes.append({"id": node["id"], "data": hardware})
    edges = [{"id": e.get("id"), "source": e["source"], "target": e["target"],
              "sourceHandle": e["sourceHandle"], "targetHandle": e["targetHandle"],
              "wireName": (e.get("data") or {}).get("wireName")} for e in graph["edges"]]
    return {"nodes": nodes, "edges": edges}


def revision_with_layout(module):
    """The revision that Flow 0.4 recorded in captures. It covered the whole document."""
    def stated(value):
        if isinstance(value, list):
            return [stated(item) for item in value]
        if not isinstance(value, dict):
            return value
        value = {key: stated(item) for key, item in value.items()}
        for ports in ("inputPorts", "outputPorts"):
            if ports in value:
                value[ports] = _stated_ports(value[ports])
        return value
    return _digest(stated(module))


def design_revision(module):
    """Only call after IR validation. Preserve port order and all nested hardware."""
    design = {key: module[key] for key in (
        "format", "formatVersion", "id", "name", "clocking", "params", "parallelization", "combinatorial"
    ) if key in module}
    design["graph"] = _graph(module["graph"])
    return _digest(design)
