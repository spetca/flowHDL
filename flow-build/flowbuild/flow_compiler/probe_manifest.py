"""Stable graph-derived probe identities mapped to generated simulator names."""

from urllib.parse import quote

from flow_compiler.graph_utils import (
    expand_port,
    GraphIndex,
    sanitize_identifier,
    subsystem_identifier,
)
from flow_compiler.signals import port_format


def _segment(value) -> str:
    return quote(str(value), safe="")


def _physical_axes(port: dict, handle_id: str) -> tuple[str | None, int | None]:
    suffix = handle_id[len(port["id"]):].lstrip("_")
    parts = suffix.split("_") if suffix else []
    component = parts.pop(0) if port_format(port).complex and parts else None
    lane = int(parts.pop(0)) if port_format(port).lanes > 1 and parts else None
    return component, lane


def _entry(path: list[str], node: dict, port: dict, handle_id: str,
           direction: str, runtime_name: str) -> dict:
    component, lane = _physical_axes(port, handle_id)
    probe_id = "/".join([
        *(f"node/{_segment(node_id)}" for node_id in path),
        f"port/{direction}/{_segment(port['id'])}",
        f"physical/{_segment(handle_id)}",
    ])
    result = {
        "id": probe_id,
        "runtimeName": runtime_name,
        "nodePath": path,
        "nodeId": str(node["id"]),
        "portId": str(port["id"]),
        "direction": direction,
        "physicalHandle": handle_id,
        "component": component,
        "lane": lane,
        "signal": port["signal"],
    }
    return result


def _walk_graph(graph: dict, path: list[str], runtime_prefix: str, display_prefix: str = ""):
    nodes = graph.get("nodes", [])
    edges = graph.get("edges", [])
    scope = GraphIndex(nodes, edges)
    readable_names = scope.aliases
    for node in nodes:
        data = node.get("data", {})
        node_path = [*path, str(node["id"])]
        nested = data.get("graph")
        if isinstance(nested, dict):
            child_prefix = runtime_prefix + subsystem_identifier(node["id"]) + "."
            yield from _walk_graph(nested, node_path, child_prefix,
                        display_prefix + sanitize_identifier(data.get("name", node["id"])) + ".")
            continue

        block_id = data.get("id")
        if block_id == "inPort":
            for port in data.get("outputPorts", []):
                for expanded in expand_port(port):
                    handle_id = expanded["handleId"]
                    runtime = runtime_prefix + scope.output_names[node["id"], handle_id]
                    entry = _entry(node_path, node, port, handle_id, "output", runtime)
                    entry["displayName"] = display_prefix + scope.output_names[node["id"], handle_id]
                    yield entry, node, port
        elif block_id == "outPort":
            node_name = sanitize_identifier(data.get("name", node["id"]))
            for port in data.get("inputPorts", []):
                for expanded in expand_port(port):
                    handle_id = expanded["handleId"]
                    suffix = handle_id[len(port["id"]):] if handle_id != port["id"] else ""
                    runtime = runtime_prefix + node_name + suffix
                    entry = _entry(node_path, node, port, handle_id, "input", runtime)
                    entry["displayName"] = display_prefix + node_name + suffix
                    yield entry, node, port
        else:
            for port in data.get("outputPorts", []):
                for expanded in expand_port(port):
                    handle_id = expanded["handleId"]
                    runtime = runtime_prefix + scope.output_names[node["id"], handle_id]
                    entry = _entry(node_path, node, port, handle_id, "output", runtime)
                    entry["displayName"] = display_prefix + readable_names[(node["id"], "output", handle_id)]
                    entry["aliasName"] = runtime_prefix + readable_names[(node["id"], "output", handle_id)]
                    yield entry, node, port


def iter_probe_ports(module_config: dict):
    """Keep the logical owners during traversal so channel lookup never retraces the path."""
    yield from _walk_graph(module_config.get("graph", {}), [], "")


def build_probe_manifest(module_config: dict) -> list[dict]:
    return [entry for entry, _, _ in iter_probe_ports(module_config)]


def select_probe_values(signals: dict, manifest: list[dict], requested: list[str] | None) -> dict:
    selected = set(requested) if requested is not None else None
    return {
        entry["id"]: signals[entry["runtimeName"]]
        for entry in manifest
        if (selected is None or entry["id"] in selected) and entry["runtimeName"] in signals
    }
