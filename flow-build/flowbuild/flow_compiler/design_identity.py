"""Version the hardware in a validated graph independently of the canvas."""
from hashlib import sha256
import json


def _graph(graph):
    nodes = []
    for node in graph["nodes"]:
        data = node["data"]
        hardware = {key: data[key] for key in (
            "id", "name", "combinatorial", "inputPorts", "outputPorts", "params", "libraryLink"
        ) if key in data}
        if data.get("graph") is not None:
            hardware["graph"] = _graph(data["graph"])
        nodes.append({"id": node["id"], "data": hardware})
    edges = [{"id": e.get("id"), "source": e["source"], "target": e["target"],
              "sourceHandle": e["sourceHandle"], "targetHandle": e["targetHandle"],
              "wireName": (e.get("data") or {}).get("wireName")} for e in graph["edges"]]
    return {"nodes": nodes, "edges": edges}


def design_revision(module):
    """Only call after IR validation. Preserve port order and all nested hardware."""
    design = {key: module[key] for key in (
        "format", "formatVersion", "id", "name", "clocking", "params", "parallelization", "combinatorial"
    ) if key in module}
    design["graph"] = _graph(module["graph"])
    return "sha256:" + sha256(json.dumps(design, sort_keys=True, separators=(",", ":")).encode()).hexdigest()
