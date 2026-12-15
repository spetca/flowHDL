import re
import keyword

from app.services.graph_analysis import topological_sort as analyze_topological_sort


def subsystem_identifier(node_id: str) -> str:
    """Injective, HDL-safe UTF-8 encoding; display names never identify instances."""
    return "n_" + str(node_id).encode("utf-8").hex()


def sanitize_identifier(name: str) -> str:
    result = re.sub(r"[^a-zA-Z0-9_]", "_", name)
    if result and result[0].isdigit():
        result = "_" + result
    if not result:
        result = "_unnamed"
    if keyword.iskeyword(result):
        result += "_"
    return result


def to_class_name(name: str) -> str:
    return "".join(w.capitalize() for w in re.split(r"[^a-zA-Z0-9]", name) if w)


def output_signal_name(node_id: str, port_id: str) -> str:
    return sanitize_identifier(f"{node_id}_{port_id}")


def physical_output_signal_name(node_id: str, port: dict, handle_id: str, edges: list) -> str:
    """Name one physical component/lane while preserving a logical wire label."""
    label = get_preferred_label(node_id, port["id"], edges)
    if label:
        suffix = handle_id[len(port["id"]):] if handle_id != port["id"] else ""
        return f"{label}{suffix}"
    return output_signal_name(node_id, handle_id)


def get_preferred_label(source_node_id: str, source_handle: str, edges: list) -> str | None:
    """Returns the user-defined wire name for the first matching edge, if set."""
    for edge in edges:
        if edge["source"] == source_node_id and edge["sourceHandle"] == source_handle:
            wire_name = (edge.get("data") or {}).get("wireName", "")
            if wire_name:
                return sanitize_identifier(str(wire_name))
    return None


def inport_signal_name(node: dict, port: dict, handle_id: str, edges: list) -> str:
    """
    Resolve the HDL signal name for an inPort output handle.
    Priority: wireName on any edge from this handle > node name (with lane suffix if parallelized).
    Falls back to node name so signals are always human-readable.
    """
    label = get_preferred_label(node["id"], port["id"], edges)
    suffix = handle_id[len(port["id"]):] if handle_id != port["id"] else ""
    if label:
        return label + suffix
    node_name = sanitize_identifier(node["data"].get("name", node["id"]))
    return node_name + suffix


def get_node_by_id(nodes: list, node_id: str) -> dict | None:
    for n in nodes:
        if n["id"] == node_id:
            return n
    return None


def readable_port_names(nodes: list, edges: list) -> dict:
    """Allocate readable aliases without replacing stable IDs or existing signals."""
    reserved = {"clk", "rst"}
    for node in nodes:
        data = node["data"]
        for port in data.get("outputPorts", []):
            for physical in expand_port(port):
                handle = physical["handleId"]
                reserved.add(inport_signal_name(node, port, handle, edges)
                             if data.get("id") == "inPort" else
                             physical_output_signal_name(node["id"], port, handle, edges))
        if data.get("id") == "outPort":
            for port in data.get("inputPorts", []):
                for physical in expand_port(port):
                    reserved.add(sanitize_identifier(data.get("name", node["id"])) + physical["handleId"][len(port["id"]):])
    names = {}
    for node in nodes:
        data = node["data"]
        if data.get("id") in {"inPort", "outPort"} or isinstance(data.get("graph"), dict):
            continue
        for direction, collection, role in [("input", "inputPorts", "in"), ("output", "outputPorts", "out")]:
            ports = data.get(collection, [])
            for index, port in enumerate(ports):
                label = port.get("name", port["id"])
                if not label or re.fullmatch(r"d(?:in|out)_\d+", label):
                    label = role if len(ports) == 1 else f"{role}_{index}"
                base = sanitize_identifier(f"{data.get('name', node['id'])}_{label}")
                for physical in expand_port(port):
                    handle = physical["handleId"]
                    preferred = base + handle[len(port["id"]):]
                    name, serial = preferred, 2
                    while name in reserved:
                        name = f"{preferred}__{serial}"
                        serial += 1
                    reserved.add(name)
                    names[(node["id"], direction, handle)] = name
    return names


def build_signal_map(nodes: list, edges: list) -> dict:
    """
    Maps (target_node_id, target_port_id) -> Python expression for the driving signal.
    Signals from inPort nodes are class attributes (self.xxx).
    All others are local variables in elaborate().

    Complex edges (dataType == "complex" on source or target port) expand to two
    signal-map entries keyed on (target, port_id + "_re") and (target, port_id + "_im").
    The base wire name is resolved from the edge's sourceHandle (not the _re/_im suffix),
    so wire labels on complex ports work correctly.

    Ports with parallelization > 1 expand per lane (unchanged).
    """
    in_port_ids = {n["id"] for n in nodes if n["data"]["id"] == "inPort"}
    node_lookup = {n["id"]: n for n in nodes}
    signal_map = {}

    for edge in edges:
        src_node = node_lookup.get(edge["source"])
        tgt_node = node_lookup.get(edge["target"])

        # Find source logical port
        src_port = None
        if src_node:
            src_port = next(
                (p for p in src_node["data"].get("outputPorts", [])
                 if p["id"] == edge["sourceHandle"]),
                None,
            )

        # Find target logical port
        tgt_port = None
        if tgt_node:
            tgt_port = next(
                (p for p in tgt_node["data"].get("inputPorts", [])
                 if p["id"] == edge["targetHandle"]),
                None,
            )

        expanded_src = expand_port(src_port) if src_port else [{"handleId": edge["sourceHandle"], "port": {}}]
        expanded_tgt = expand_port(tgt_port) if tgt_port else [{"handleId": edge["targetHandle"], "port": {}}]

        if len(expanded_src) > 1 or len(expanded_tgt) > 1:
            # Complexity and samples-per-cycle are orthogonal: expand_port emits
            # their Cartesian product in the same deterministic order on each end.
            for exp_s, exp_t in zip(expanded_src, expanded_tgt):
                src_handle = exp_s["handleId"]
                tgt_handle = exp_t["handleId"]
                if edge["source"] in in_port_ids and src_node and src_port:
                    raw = inport_signal_name(src_node, src_port, src_handle, edges)
                else:
                    raw = physical_output_signal_name(edge["source"], src_port, src_handle, edges)
                expr = f"self.{raw}" if edge["source"] in in_port_ids else raw
                signal_map[(edge["target"], tgt_handle)] = expr

        else:
            # Scalar (no expansion) — fast path
            if edge["source"] in in_port_ids and src_node and src_port:
                raw = inport_signal_name(src_node, src_port, edge["sourceHandle"], edges)
            else:
                label = get_preferred_label(edge["source"], edge["sourceHandle"], edges)
                raw = label if label else output_signal_name(edge["source"], edge["sourceHandle"])
            expr = f"self.{raw}" if edge["source"] in in_port_ids else raw
            signal_map[(edge["target"], edge["targetHandle"])] = expr

    return signal_map


def build_signal_info_map(nodes: list, edges: list) -> dict:
    """Maps signal_name -> source port dict (width/signed lookup)."""
    info = {}
    readable = readable_port_names(nodes, edges)
    for node in nodes:
        for direction, collection in [("input", "inputPorts"), ("output", "outputPorts")]:
            for port in node["data"].get(collection, []):
                for expanded in expand_port(port):
                    alias = readable.get((node["id"], direction, expanded["handleId"]))
                    if alias:
                        info[alias] = port
    for edge in edges:
        label = get_preferred_label(edge["source"], edge["sourceHandle"], edges)
        sig_name = label if label else output_signal_name(edge["source"], edge["sourceHandle"])
        src_node = get_node_by_id(nodes, edge["source"])
        if src_node:
            for port in src_node["data"].get("outputPorts", []):
                if port["id"] == edge["sourceHandle"]:
                    info[sig_name] = port
                    for expanded in expand_port(port):
                        info[physical_output_signal_name(
                            edge["source"], port, expanded["handleId"], edges
                        )] = port
                    break
    return info


def topological_sort(nodes: list, edges: list) -> list[str]:
    """
    Kahn's algorithm.
    Verified stateful outputs are registered values, so dependencies from them
    do not create combinational ordering constraints.
    Raises ValueError only on purely combinatorial cycles.
    """
    return analyze_topological_sort(nodes, edges)


def get_param_value(node: dict, param_id: str, default=None):
    for p in node["data"].get("params", []):
        # Check 'id' first, fallback to 'name' for older or manually created JSON
        if p.get("id") == param_id or p.get("name") == param_id:
            return p["value"]
    return default


def amaranth_shape(width: int, signed_flag: bool) -> str:
    if signed_flag:
        return f"signed({width})"
    return f"unsigned({width})"


def expand_port(port: dict) -> list[dict]:
    """
    Expand a logical port into physical handle descriptors.

    Mirrors the frontend's expandPort() in src/lib/PortExpansion.ts.

    Returns a list of {"handleId": str, "port": dict}.
    """
    base = port["id"]
    is_complex = port.get("dataType") == "complex"
    para = int(port.get("parallelization", 1))

    # No expansion — most common path
    if not is_complex and para <= 1:
        return [{"handleId": base, "port": port}]

    components = ["re", "im"] if is_complex else [None]
    lanes = list(range(para)) if para > 1 else [None]

    result = []
    for comp in components:
        for lane in lanes:
            parts = [base]
            if comp is not None:
                parts.append(comp)
            if lane is not None:
                parts.append(str(lane))
            result.append({"handleId": "_".join(parts), "port": port})
    return result


def has_sequential_blocks(nodes: list) -> bool:
    """Return whether a graph needs a clock, as declared by block contracts."""
    from app.services.block_contracts import block_requires_clock

    for n in nodes:
        if block_requires_clock(n["data"]):
            return True
    return False


def natural_port_key(port):
    """Sort ``din_2`` before ``din_10``: a plain string sort reverses them past ten ports."""
    import re
    return [int(part) if part.isdigit() else part for part in re.split(r"(\d+)", str(port["id"]))]
