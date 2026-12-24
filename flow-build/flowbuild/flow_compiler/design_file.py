"""Read the documents that the editor saves."""
import json
from pathlib import Path

from flow_compiler.ir_schema import (CANONICAL_CLOCKING, CURRENT_IR_VERSION, SUPPORTED_LEGACY_VERSIONS,
                                     signal_from_fields)

PROJECT_VERSIONS = (1, 2)
BLOCK_KEYS = ("id", "name", "combinatorial", "inputPorts", "outputPorts", "params", "libraryLink")
PORT_FIELDS = ("widthValue", "signed", "parallelization", "dataType", "fractionBits")
EDGE_KEYS = ("id", "source", "target", "sourceHandle", "targetHandle")


class DesignFileError(ValueError):
    """The file is not a Flow document that this compiler can read."""


def read_design(path: str | Path) -> dict:
    """Return the flow-ir graph in a saved project or exported IR file. It is not validated yet."""
    return parse_design(Path(path).read_bytes())


def parse_design(content: str | bytes) -> dict:
    try:
        document = json.loads(content)
    except (ValueError, RecursionError) as error:
        raise DesignFileError(f"Not a JSON document: {error}") from error
    return design_from_document(document)


def design_from_document(document) -> dict:
    """Take the hardware from a project. Layout, tests and simulation settings are not compiler input."""
    graph = document.get("graph") if isinstance(document, dict) else None
    if not isinstance(graph, dict) or not all(isinstance(graph.get(key), list) for key in ("nodes", "edges")):
        raise DesignFileError("A Flow document needs graph.nodes and graph.edges arrays")
    kind, version = document.get("format"), document.get("formatVersion")
    if kind is None and version is None:
        version = 0  # Files from before the format was versioned.
    elif kind not in ("flow-project", "flow-ir"):
        raise DesignFileError(f"Unsupported Flow document format: {kind!r}")
    elif type(version) is not int or version not in (
            PROJECT_VERSIONS if kind == "flow-project" else SUPPORTED_LEGACY_VERSIONS | {CURRENT_IR_VERSION}):
        raise DesignFileError(f"Unsupported {kind} format version: {version!r}")
    # The editor compiles an open design under these fields, so both give the hardware the same revision.
    return {
        "id": "module", "name": document.get("name", "flow_module"), "params": [], "parallelization": 1,
        "combinatorial": False, "clocking": document.get("clocking", CANONICAL_CLOCKING),
        **({"format": "flow-ir", "formatVersion": version} if version else {}),
        "graph": _hardware(graph),
    }


def _port(port):
    """Rebuild a stored descriptor from the port's own fields, which win in the editor after a manual change."""
    if isinstance(port, dict) and "signal" in port and all(key in port for key in PORT_FIELDS) \
            and type(port["widthValue"]) is int:
        return {**port, "signal": signal_from_fields(port)}
    return port


def _hardware(graph: dict) -> dict:
    """Keep what the compiler reads. Entries of the wrong shape stay, so that validation can name them."""
    def node(item):
        if not isinstance(item, dict) or not isinstance(item.get("data"), dict):
            return item
        data = {key: item["data"][key] for key in BLOCK_KEYS if key in item["data"]}
        for ports in ("inputPorts", "outputPorts"):
            if isinstance(data.get(ports), list):
                data[ports] = [_port(port) for port in data[ports]]
        nested = item["data"].get("graph")
        if nested is not None:
            readable = isinstance(nested, dict) and isinstance(nested.get("nodes"), list) \
                and isinstance(nested.get("edges"), list)
            data["graph"] = _hardware(nested) if readable else nested
        return {**({"id": item["id"]} if "id" in item else {}), "data": data}

    def edge(item):
        if not isinstance(item, dict):
            return item
        wire = item["data"].get("wireName") if isinstance(item.get("data"), dict) else None
        return {**{key: item[key] for key in EDGE_KEYS if key in item}, **({"data": {"wireName": wire}} if wire else {})}

    try:
        return {"nodes": [node(item) for item in graph["nodes"]], "edges": [edge(item) for item in graph["edges"]]}
    except RecursionError as error:
        raise DesignFileError("The design is nested too deeply") from error
