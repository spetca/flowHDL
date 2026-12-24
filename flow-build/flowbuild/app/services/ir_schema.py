"""Versioned Flow semantic-IR normalization and validation."""

from __future__ import annotations

from copy import deepcopy
from dataclasses import dataclass
from typing import Any

from app.services.port_order import has_declared_port_order, ordered_ports
from app.services.type_inference import infer_binary_arithmetic
from app.services.graph_analysis import combinational_cycles
from app.services.block_contracts import annotate_and_validate_block_contracts, get_block_contract_catalog
from app.services.hdl_generator.graph_utils import sanitize_identifier


CURRENT_IR_VERSION = 2
SUPPORTED_LEGACY_VERSIONS = {0, 1}

CANONICAL_CLOCKING = {
    "domains": [{
        "id": "sync",
        "edge": "rising",
        "reset": {"mode": "synchronous", "polarity": "active_high"},
    }],
}


@dataclass(frozen=True)
class IRDiagnostic:
    code: str
    severity: str
    message: str
    node_id: str | None = None
    port_id: str | None = None
    edge_id: str | None = None
    node_path: tuple[str, ...] | None = None

    def as_dict(self) -> dict[str, Any]:
        result: dict[str, Any] = {
            "code": self.code,
            "severity": self.severity,
            "message": self.message,
        }
        if self.node_id is not None:
            result["node_id"] = self.node_id
        if self.port_id is not None:
            result["port_id"] = self.port_id
        if self.edge_id is not None:
            result["edge_id"] = self.edge_id
        if self.node_path is not None:
            result["node_path"] = list(self.node_path)
        return result


class IRValidationError(ValueError):
    def __init__(self, diagnostics: list[IRDiagnostic]):
        self.diagnostics = diagnostics
        super().__init__("; ".join(d.message for d in diagnostics))


MAXIMUM_COMPONENT_BITS = 8192  # Wider words exceed what the simulator and Verilog tools handle.
MAXIMUM_HIERARCHY_DEPTH = 48
# Names the generated module uses for its own clock, reset, methods and diagnostics.
RESERVED_BOUNDARY_NAMES = {"clk", "rst", "ports", "elaborate", "_create_domain", "_sigs", "_state_sigs", "_sub_sigs",
                           "_memories", "_fault_sigs", "_graph_node_id"}


def _hierarchy_depth(graph) -> int:
    """Count nested subsystem levels without recursion, because the input is not yet trusted."""
    depth, level = 0, [graph]
    while level:
        nodes = [node for graph in level if isinstance(graph, dict) and isinstance(graph.get("nodes"), list)
                 for node in graph["nodes"]]
        level = [node["data"]["graph"] for node in nodes if isinstance(node, dict)
                 and isinstance(node.get("data"), dict) and isinstance(node["data"].get("graph"), dict)]
        depth += bool(level)
        if depth > MAXIMUM_HIERARCHY_DEPTH:
            break
    return depth


def _name_error(name) -> str | None:
    if not isinstance(name, str):
        return "must be text"
    if any(character == "\0" or 0xD800 <= ord(character) <= 0xDFFF for character in name):
        return "contains a character that cannot be written to a file"
    return None


def _canonical_from_legacy(port: dict) -> dict:
    width = port.get("widthValue", 16)
    signed = port.get("signed", True)
    parallelization = port.get("parallelization", 1)
    data_type = port.get("dataType", "int")
    fraction_width = port.get("fractionBits", 0)

    if data_type == "float":
        formats = {16: "binary16", 32: "binary32", 64: "binary64"}
        scalar = {"kind": "float", "format": formats.get(width, f"unsupported-{width}")}
    elif data_type == "fixed" or (data_type == "complex" and fraction_width != 0):
        scalar = {
            "kind": "fixed",
            "signed": signed,
            "width": width,
            "fractionWidth": fraction_width,
        }
    else:
        scalar = {"kind": "integer", "signed": signed, "width": width}

    return {
        "type": {
            "scalar": scalar,
            "complexity": "complex" if data_type == "complex" else "real",
            "shape": [],
        },
        "timing": {"samplesPerCycle": parallelization},
    }


def _normalize_port(port: dict) -> dict:
    """Materialize transitional fields once, including for descriptor-only ports."""
    descriptor = port.get("signal")
    if descriptor is None:
        descriptor = _canonical_from_legacy(port)
    if not isinstance(descriptor, dict):
        raise ValueError("Expected a signal descriptor object")
    signal_type, timing = descriptor.get("type"), descriptor.get("timing")
    if not isinstance(signal_type, dict) or not isinstance(timing, dict):
        raise ValueError("Signal descriptors require type and timing objects")
    scalar = signal_type.get("scalar")
    if not isinstance(scalar, dict):
        raise ValueError("Expected a scalar type object")
    kind = scalar.get("kind")
    if kind in ("integer", "fixed"):
        if (type(scalar.get("width")) is not int or scalar["width"] < 1
                or type(scalar.get("signed")) is not bool
                or type(scalar.get("fractionWidth", 0)) is not int):
            raise ValueError("Expected positive integer width, boolean signed and integer fraction width")
        port.setdefault("widthValue", scalar["width"])
        port.setdefault("signed", scalar["signed"])
        port.setdefault("fractionBits", scalar.get("fractionWidth", 0))
        data_type = "complex" if signal_type.get("complexity") == "complex" else "fixed" if kind == "fixed" else "int"
        port.setdefault("dataType", data_type)
    port.setdefault("parallelization", timing.get("samplesPerCycle", 1))
    if (type(port.get("widthValue")) is not int or port["widthValue"] < 1
            or type(port.get("signed")) is not bool or type(port.get("fractionBits", 0)) is not int
            or type(port.get("parallelization")) is not int
            or port.get("dataType") not in ("int", "fixed", "complex", "float")):
        raise ValueError("Invalid port width, signedness, fraction width, lane count or data type")
    if max(port["widthValue"], abs(port.get("fractionBits", 0))) > MAXIMUM_COMPONENT_BITS:
        raise ValueError(f"Port width and fraction bits are limited to {MAXIMUM_COMPONENT_BITS}")
    return _canonical_from_legacy(port)


def _walk_nodes(nodes: list, diagnostics: list[IRDiagnostic]) -> None:
    seen_ids = set()
    seen_names = set()
    for node in nodes:
        if not isinstance(node, dict):
            diagnostics.append(IRDiagnostic(
                "E_IR_NODE_INVALID", "error", "Graph nodes must be objects"
            ))
            continue

        node_id = str(node.get("id", "")) or None
        if not node_id or not isinstance(node.get("id"), str):
            diagnostics.append(IRDiagnostic("E_NODE_ID_INVALID", "error", "Expected a non-empty node ID"))
            continue
        if node_id in seen_ids:
            diagnostics.append(IRDiagnostic(
                "E_NODE_ID_DUPLICATE", "error", "Node IDs must be unique within each graph", node_id
            ))
        seen_ids.add(node_id)
        data = node.get("data")
        if not isinstance(data, dict):
            diagnostics.append(IRDiagnostic(
                "E_IR_NODE_DATA_INVALID", "error", "Node data must be an object", node_id
            ))
            continue

        if not isinstance(data.get("id"), str) or not data["id"]:
            diagnostics.append(IRDiagnostic("E_BLOCK_CONTRACT_MISSING", "error", "Expected a block kind", node_id))
            continue
        name = data.get("name", node_id)
        if not isinstance(name, str) or not name.strip():
            diagnostics.append(IRDiagnostic("E_NODE_NAME_INVALID", "error", "Block name must not be empty", node_id))
        elif _name_error(name):
            diagnostics.append(IRDiagnostic("E_NODE_NAME_INVALID", "error", f"Block name {_name_error(name)}", node_id))
        else:
            sanitized = sanitize_identifier(name)
            if data.get("id") in {"inPort", "outPort"} and sanitized in RESERVED_BOUNDARY_NAMES:
                diagnostics.append(IRDiagnostic("E_NODE_NAME_RESERVED", "error",
                    f"Port name '{name}' is reserved for the generated hardware. Rename the port", node_id))
            if sanitized in seen_names:
                diagnostics.append(IRDiagnostic("E_NODE_NAME_DUPLICATE", "error",
                    f"Block name '{name}' conflicts with another block in this graph after HDL sanitization", node_id))
            seen_names.add(sanitized)

        for collection in ("inputPorts", "outputPorts"):
            ports = data.get(collection, [])
            if not isinstance(ports, list):
                diagnostics.append(IRDiagnostic(
                    "E_IR_PORTS_INVALID", "error", f"{collection} must be an array", node_id
                ))
                continue

            port_ids = set()
            for port in ports:
                if not isinstance(port, dict):
                    diagnostics.append(IRDiagnostic(
                        "E_IR_PORT_INVALID", "error", "Ports must be objects", node_id
                    ))
                    continue
                port_id = port.get("id")
                if not isinstance(port_id, str) or not port_id or port_id in port_ids:
                    diagnostics.append(IRDiagnostic("E_IR_PORT_INVALID", "error",
                        "Ports in each direction require unique non-empty IDs", node_id))
                    continue
                port_ids.add(port_id)
                if _name_error(port.get("name") or ""):
                    diagnostics.append(IRDiagnostic("E_IR_PORT_INVALID", "error",
                        f"Port name {_name_error(port['name'])}", node_id, port_id))
                try:
                    expected = _normalize_port(port)
                except (TypeError, ValueError) as error:
                    diagnostics.append(IRDiagnostic("E_IR_PORT_INVALID", "error", str(error), node_id, port_id))
                    continue
                actual = port.get("signal")
                if actual is None:
                    port["signal"] = expected
                    diagnostics.append(IRDiagnostic(
                        "W_SIGNAL_DESCRIPTOR_SYNTHESIZED",
                        "warning",
                        "Canonical signal descriptor was synthesized from legacy port fields",
                        node_id,
                        port_id,
                    ))
                elif actual != expected:
                    diagnostics.append(IRDiagnostic(
                        "E_SIGNAL_DESCRIPTOR_MISMATCH",
                        "error",
                        "Canonical signal descriptor disagrees with transitional legacy port fields",
                        node_id,
                        port_id,
                    ))

                signal = port.get("signal", expected)
                shape = signal.get("type", {}).get("shape") if isinstance(signal, dict) else None
                if shape:
                    diagnostics.append(IRDiagnostic(
                        "E_SIGNAL_SHAPE_UNSUPPORTED",
                        "error",
                        "Vector and matrix shapes require lowered-IR backend support",
                        node_id,
                        port_id,
                    ))

        nested = data.get("graph")
        if nested is None and data["id"] == "module":
            diagnostics.append(IRDiagnostic("E_IR_SCHEMA_INVALID", "error", "A subsystem requires a graph", node_id))
        if nested is not None:
            if not isinstance(nested, dict) or not isinstance(nested.get("nodes"), list):
                diagnostics.append(IRDiagnostic("E_IR_SCHEMA_INVALID", "error",
                    "A subsystem graph requires a nodes array", node_id))
            else:
                _walk_nodes(nested["nodes"], diagnostics)


def _validate_hierarchy_interfaces(nodes: list, diagnostics: list[IRDiagnostic]) -> None:
    """Migrate legacy order once, then validate explicit boundary references."""
    for node in nodes:
        data = node["data"]
        graph = data.get("graph")
        if not isinstance(graph, dict) or not isinstance(graph.get("nodes"), list):
            continue
        children = graph["nodes"]
        for outer_key, boundary_kind, inner_key in (
            ("inputPorts", "inPort", "outputPorts"),
            ("outputPorts", "outPort", "inputPorts"),
        ):
            outer = data.get(outer_key, [])
            inner = [(child, port) for child in children if child["data"].get("id") == boundary_kind
                     for port in child["data"].get(inner_key, [])]
            if len(outer) != len(inner):
                diagnostics.append(IRDiagnostic(
                    "E_HIERARCHY_INTERFACE", "error",
                    f"Subsystem {outer_key} count does not match its inner boundary", str(node["id"]),
                ))
                continue
            if outer and all("boundaryRef" not in port for port in outer):
                for external, (child, internal) in zip(outer, inner):
                    external["boundaryRef"] = {"nodeId": child["id"], "portId": internal["id"]}
                diagnostics.append(IRDiagnostic(
                    "W_HIERARCHY_BOUNDARY_SYNTHESIZED", "warning",
                    "Persistent boundary references were synthesized from legacy port order", str(node["id"]),
                ))
            lookup = {(child["id"], port["id"]): port for child, port in inner}
            used = set()
            for external in outer:
                ref = external.get("boundaryRef")
                key = (ref.get("nodeId"), ref.get("portId")) if isinstance(ref, dict) else (None, None)
                if not all(isinstance(value, str) for value in key) or key not in lookup or key in used:
                    diagnostics.append(IRDiagnostic(
                        "E_HIERARCHY_BOUNDARY_REF", "error",
                        "Boundary reference must uniquely identify an inner port of the correct direction",
                        str(node["id"]), str(external["id"]),
                    ))
                    continue
                used.add(key)
                internal = lookup[key]
                if external["signal"] != internal["signal"]:
                    diagnostics.append(IRDiagnostic(
                        "E_HIERARCHY_INTERFACE", "error",
                        "Subsystem port type/timing differs from its inner boundary; "
                        "use matching interfaces and explicit casts inside the graph",
                        str(node["id"]), str(external["id"]),
                    ))
        _validate_hierarchy_interfaces(children, diagnostics)


def _order_primitive_ports(nodes: list, diagnostics: list[IRDiagnostic], path: tuple[str, ...] = ()) -> None:
    """Put each primitive's ports in role order once, so that no later consumer depends on the order in the file."""
    for node in nodes:
        data, node_path = node["data"], (*path, node["id"])
        if isinstance(data.get("graph"), dict):
            _order_primitive_ports(data["graph"]["nodes"], diagnostics, node_path)
        elif not has_declared_port_order(data["id"]):
            for collection in ("inputPorts", "outputPorts"):
                try:
                    data[collection] = ordered_ports(data.get(collection, []))
                except ValueError as error:
                    diagnostics.append(IRDiagnostic("E_BLOCK_PORT_ID", "error",
                        f"Block '{data.get('name', node['id'])}': {error}", node["id"], node_path=node_path))


def _validate_signal_names(graph, diagnostics, path=()):
    """Check the namespace actually used by the generator and the simulator."""
    from .hdl_generator.graph_utils import (expand_port, inport_signal_name,
        physical_output_signal_name, sanitize_identifier)
    reserved = set("m self platform Signal Module Mux Cat Const signed unsigned ClockDomain "
                   "ClockSignal ResetSignal Array Memory ports elaborate clk rst _sigs _state_sigs "
                   "_memories _create_domain _submodules range len int bool max min".split())
    labels, owners, sinks = {}, {}, set()
    edges = graph["edges"]
    drivers = {(e["target"], e["targetHandle"]): (e["source"], e["sourceHandle"]) for e in edges}
    internal = {n["id"] for n in graph["nodes"] if n["data"]["id"] != "inPort"}
    for edge in edges:
        data = edge.get("data") or {}
        if not isinstance(data, dict):
            diagnostics.append(IRDiagnostic("E_EDGE_INVALID", "error", "Invalid wire data", edge_id=edge.get("id")))
            return
        label = data.get("wireName")
        if not label:
            continue
        key = (edge["source"], edge["sourceHandle"])
        name = sanitize_identifier(str(label))
        reason = None
        if name in reserved or name.startswith("__"):
            reason = f"Wire name {name!r} is reserved"
        elif labels.setdefault(key, name) != name:
            reason = "Branches of one signal must use the same wire name"
        if reason:
            diagnostics.append(IRDiagnostic("E_WIRE_NAME", "error", reason, *key,
                edge_id=edge.get("id"), node_path=(*path, key[0])))
    for node in graph["nodes"]:
        data, nid = node["data"], node["id"]
        if isinstance(data.get("graph"), dict):
            _validate_signal_names(data["graph"], diagnostics, (*path, nid))
            continue
        output = data["id"] == "outPort"
        for port in data.get("inputPorts" if output else "outputPorts", []):
            for expanded in expand_port(port):
                handle = expanded["handleId"]
                if output:
                    name = sanitize_identifier(data.get("name", nid)) + handle[len(port["id"]):]
                elif data["id"] == "inPort":
                    name = inport_signal_name(node, port, handle, labels)
                else:
                    name = physical_output_signal_name(nid, port, handle, labels)
                owner = (nid, handle)
                duplicate_sink = output and name in sinks
                if output:
                    sinks.add(name)
                    # An output port may repeat its own driver's wire label.
                    source, source_handle = drivers[(nid, port["id"])]
                    if source in internal:
                        owner = (source, source_handle + handle[len(port["id"]):])
                previous = owners.setdefault(name, owner)
                if previous != owner or duplicate_sink:
                    diagnostics.append(IRDiagnostic("E_SIGNAL_COLLISION", "error",
                        f"Signal {name!r} also belongs to {previous[0]}.{previous[1]}. Rename one signal.",
                        nid, port["id"], node_path=(*path, nid)))


def _validate_graph_edges(graph: dict, diagnostics: list[IRDiagnostic],
                          path: tuple[str, ...] = ()) -> None:
    """Validate logical connectivity before lowering can zip or overwrite wires."""
    ports = {(node["id"], collection, port["id"]): port
             for node in graph["nodes"] for collection in ("inputPorts", "outputPorts")
             for port in node["data"].get(collection, [])}
    edges = graph.get("edges")
    if not isinstance(edges, list):
        diagnostics.append(IRDiagnostic("E_GRAPH_EDGES_INVALID", "error", "Graph edges must be an array", node_path=path))
        return
    driven = set()
    for edge in edges:
        if not isinstance(edge, dict):
            diagnostics.append(IRDiagnostic("E_EDGE_INVALID", "error", "Edges must be objects", node_path=path))
            continue
        edge_id = str(edge.get("id", ""))
        resolved = []
        for endpoint, handle, collection in (("source", "sourceHandle", "outputPorts"),
                                              ("target", "targetHandle", "inputPorts")):
            node_id, port_id = edge.get(endpoint), edge.get(handle)
            port = (ports.get((node_id, collection, port_id))
                    if isinstance(node_id, str) and isinstance(port_id, str) else None)
            if port is None:
                diagnostics.append(IRDiagnostic(
                    "E_EDGE_ENDPOINT", "error",
                    f"Edge '{edge_id}' {endpoint} must identify an existing logical {'output' if endpoint == 'source' else 'input'} port",
                    str(node_id), str(port_id), edge_id, (*path, str(node_id)),
                ))
            resolved.append(port)
        source, target = resolved
        if source is None or target is None:
            continue
        destination = (edge["target"], edge["targetHandle"])
        if destination in driven:
            diagnostics.append(IRDiagnostic(
                "E_EDGE_MULTIPLE_DRIVERS", "error", f"Edge '{edge_id}' adds a second driver to an input port",
                *destination, edge_id, (*path, edge["target"]),
            ))
        driven.add(destination)
        source_signal, target_signal = source["signal"], target["signal"]
        if source_signal != target_signal:
            diagnostics.append(IRDiagnostic(
                "E_EDGE_SIGNAL_MISMATCH", "error",
                f"Edge '{edge_id}' signal type/timing differs between source and target; "
                "match port formats or insert an explicit conversion block",
                *destination, edge_id, (*path, edge["target"]),
            ))
    for node in graph["nodes"]:
        nested = node["data"].get("graph")
        if isinstance(nested, dict) and isinstance(nested.get("nodes"), list):
            _validate_graph_edges(nested, diagnostics, (*path, node["id"]))
    for node in graph["nodes"]:
        node_id = str(node["id"])
        for port in node["data"].get("inputPorts", []):
            port_id = str(port["id"])
            if (node_id, port_id) not in driven:
                block_name = str(node["data"].get("name", node_id))
                diagnostics.append(IRDiagnostic(
                    "E_INPUT_UNCONNECTED", "error",
                    f"Input port '{port.get('name') or port_id}' on block '{block_name}' has no driver",
                    node_id, port_id, node_path=(*path, node_id),
                ))


def _validate_arithmetic_nodes(nodes: list, diagnostics: list[IRDiagnostic]) -> None:
    operations = {"binary_add": "add", "binary_subtract": "add", "binary_multiply": "multiply"}
    catalog = get_block_contract_catalog()["blocks"]
    for node in nodes:
        if not isinstance(node, dict) or not isinstance(node.get("data"), dict):
            continue
        data = node["data"]
        kind = "module" if "graph" in data and isinstance(data["graph"], dict) else data.get("id")
        operation = operations.get(catalog.get(kind, {}).get("inferenceRule"))
        inputs = data.get("inputPorts", [])
        outputs = data.get("outputPorts", [])
        if operation:
            node_id = str(node.get("id", "")) or None
            if len(inputs) != 2 or len(outputs) != 1:
                diagnostics.append(IRDiagnostic(
                    "E_ARITHMETIC_PORT_COUNT", "error",
                    f"{kind} requires two inputs and one output", node_id,
                ))
                continue
            output = outputs[0]
            try:
                expected = infer_binary_arithmetic(operation, inputs[0]["signal"], inputs[1]["signal"])
            except (KeyError, TypeError, ValueError) as error:
                diagnostics.append(IRDiagnostic(
                    "E_ARITHMETIC_INPUT_INCOMPATIBLE", "error", str(error), node_id
                ))
            else:
                if output.get("signal") != expected:
                    diagnostics.append(IRDiagnostic(
                        "E_ARITHMETIC_OUTPUT_TYPE",
                        "error",
                        "Arithmetic output signal does not match canonical full-precision inference",
                        node_id,
                        str(output.get("id", output.get("name", ""))) or None,
                    ))

        nested = data.get("graph")
        if isinstance(nested, dict) and isinstance(nested.get("nodes"), list):
            _validate_arithmetic_nodes(nested["nodes"], diagnostics)


def _validate_combinational_cycles(graph: dict, diagnostics: list[IRDiagnostic],
                                   path: tuple[str, ...] = ()) -> None:
    nodes, edges = graph.get("nodes"), graph.get("edges")
    if not isinstance(nodes, list) or not isinstance(edges, list):
        return
    for component in combinational_cycles(nodes, edges):
        names = ", ".join(component)
        message = f"Combinational cycle connects blocks {names}; insert a Delay to define clocked feedback"
        for node_id in component:
            diagnostics.append(IRDiagnostic(
                "E_COMBINATIONAL_CYCLE", "error", message,
                node_id=node_id, node_path=(*path, node_id),
            ))
    for node in nodes:
        nested = node["data"].get("graph")
        if isinstance(nested, dict) and isinstance(nested.get("nodes"), list):
            _validate_combinational_cycles(nested, diagnostics, (*path, node["id"]))


def _validate_library_links(graph: dict, diagnostics: list[IRDiagnostic], path: tuple[str, ...] = ()) -> None:
    for node in graph.get("nodes", []):
        data = node["data"]
        if "libraryLink" in data:
            link = data["libraryLink"]
            valid = (isinstance(link, dict) and type(link.get("formatVersion")) is int
                     and link["formatVersion"] == 1
                     and isinstance(link.get("libraryId"), str) and bool(link["libraryId"])
                     and isinstance(link.get("revision"), str)
                     and len(link["revision"]) == 71 and link["revision"].startswith("sha256:")
                     and all(c in "0123456789abcdef" for c in link["revision"][7:])
                     and link.get("state") in ("linked", "detached")
                     and set(link) <= {"formatVersion", "libraryId", "revision", "state", "generator"}
                     and ("generator" not in link or _valid_generator_reference(link["generator"]))
                     and isinstance(data.get("graph"), dict)
                     and isinstance(data["graph"].get("nodes"), list)
                     and isinstance(data["graph"].get("edges"), list))
            if not valid:
                diagnostics.append(IRDiagnostic(
                    "E_LIBRARY_SNAPSHOT_INVALID", "error", "Invalid or unsupported library snapshot metadata",
                    node_id=node["id"], node_path=(*path, node["id"]),
                ))
        if isinstance(data.get("graph"), dict) and isinstance(data["graph"].get("nodes"), list):
            _validate_library_links(data["graph"], diagnostics, (*path, node["id"]))


def _valid_generator_reference(ref):
    # Unknown generator versions remain readable: snapshots need no installed generator.
    return (isinstance(ref, dict) and set(ref) == {"id", "version", "parameters"}
            and isinstance(ref["id"], str) and bool(ref["id"])
            and isinstance(ref["version"], str) and bool(ref["version"])
            and isinstance(ref["parameters"], dict))


def normalize_and_validate_ir(
    module_config: dict,
    *,
    required_capability: str | None = None,
) -> tuple[dict, list[dict]]:
    """Return a normalized v2 copy and structured warnings, or raise on errors."""
    if not isinstance(module_config, dict):
        raise IRValidationError([IRDiagnostic(
            "E_IR_SCHEMA_INVALID", "error", "Module configuration must be an object"
        )])

    if _hierarchy_depth(module_config.get("graph")) > MAXIMUM_HIERARCHY_DEPTH:
        raise IRValidationError([IRDiagnostic("E_IR_SCHEMA_INVALID", "error",
            f"Subsystems can be nested at most {MAXIMUM_HIERARCHY_DEPTH} levels deep")])

    normalized = deepcopy(module_config)
    diagnostics: list[IRDiagnostic] = []
    raw_format = normalized.get("format")
    raw_version = normalized.get("formatVersion")

    if raw_format is None and raw_version is None:
        source_version = 0
    else:
        if raw_format != "flow-ir":
            raise IRValidationError([IRDiagnostic(
                "E_IR_FORMAT_INVALID",
                "error",
                f"Compiler endpoints require format 'flow-ir'; received {raw_format!r}",
            )])
        if type(raw_version) is not int:
            raise IRValidationError([IRDiagnostic(
                "E_IR_VERSION_INVALID", "error", "formatVersion must be an integer"
            )])
        source_version = raw_version

    if source_version not in SUPPORTED_LEGACY_VERSIONS | {CURRENT_IR_VERSION}:
        raise IRValidationError([IRDiagnostic(
            "E_IR_VERSION_UNSUPPORTED",
            "error",
            f"Unsupported flow-ir format version: {source_version}",
        )])

    graph = normalized.get("graph")
    if not isinstance(graph, dict) or not isinstance(graph.get("nodes"), list) or not isinstance(graph.get("edges"), list):
        raise IRValidationError([IRDiagnostic(
            "E_IR_SCHEMA_INVALID", "error", "module.graph must contain nodes and edges arrays"
        )])

    if source_version != CURRENT_IR_VERSION:
        diagnostics.append(IRDiagnostic(
            "W_IR_MIGRATED",
            "warning",
            f"Migrated flow-ir v{source_version} to v{CURRENT_IR_VERSION}",
        ))

    if _name_error(normalized.get("name", "")):
        diagnostics.append(IRDiagnostic("E_IR_SCHEMA_INVALID", "error", f"The design name {_name_error(normalized['name'])}"))
    normalized["format"] = "flow-ir"
    normalized["formatVersion"] = CURRENT_IR_VERSION
    clocking = normalized.get("clocking")
    if clocking is not None and clocking != CANONICAL_CLOCKING:
        diagnostics.append(IRDiagnostic(
            "E_CLOCKING_UNSUPPORTED",
            "error",
            "Only the sync rising-edge domain with synchronous active-high reset is supported",
        ))
    _walk_nodes(graph["nodes"], diagnostics)
    if not any(item.severity == "error" for item in diagnostics):
        if "libraryLink" in normalized:
            _validate_library_links({"nodes": [{"id": "$module", "data": normalized}]}, diagnostics)
        else:
            _validate_library_links(graph, diagnostics)
        _validate_hierarchy_interfaces(graph["nodes"], diagnostics)
        _order_primitive_ports(graph["nodes"], diagnostics)
        diagnostics.extend(IRDiagnostic(
            item.code, "error", item.message, item.node_id, item.port_id,
            node_path=item.node_path,
        ) for item in annotate_and_validate_block_contracts(
            graph["nodes"], required_capability=required_capability
        ))
    if not any(item.severity == "error" for item in diagnostics):
        # Every migrated document is valid v2 before any consumer sees it.
        _validate_graph_edges(graph, diagnostics)
        _validate_arithmetic_nodes(graph["nodes"], diagnostics)
        if not any(item.severity == "error" for item in diagnostics):
            _validate_signal_names(graph, diagnostics)
            _validate_combinational_cycles(graph, diagnostics)

    errors = [item for item in diagnostics if item.severity == "error"]
    if errors:
        raise IRValidationError(errors)
    return normalized, [item.as_dict() for item in diagnostics]
