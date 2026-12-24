import re
import keyword
from functools import cached_property

from flow_compiler.block_contracts import block_requires_clock, parameter_value
from flow_compiler.graph_analysis import topological_sort as analyze_topological_sort
from flow_compiler.signals import port_format


def subsystem_identifier(node_id: str) -> str:
    """Injective, HDL-safe UTF-8 encoding; display names never identify instances."""
    return "n_" + str(node_id).encode("utf-8").hex()


def sanitize_identifier(name: str) -> str:
    result = re.sub(r"[^a-zA-Z0-9_]", "_", name)
    if result and result[0].isdigit():
        result = "_" + result
    # Python renames attributes that begin with two underscores, and a suffix such as _re can add the second.
    if not result.strip("_"):
        result = "_unnamed"
    result = re.sub(r"^__+", "_", result)
    if keyword.iskeyword(result):
        result += "_"
    return result


def to_class_name(name: str) -> str:
    result = "".join(w.capitalize() for w in re.split(r"[^a-zA-Z0-9]", name) if w)
    # "3 GHz" and "none" are valid design names, but 3Ghz and None are not valid class names.
    return "Flow" + result if result[:1].isdigit() or keyword.iskeyword(result) else result


def output_signal_name(node_id: str, port_id: str) -> str:
    return sanitize_identifier(f"{node_id}_{port_id}")


# Names that a generated module uses itself. A wire or an internal signal cannot take them.
GENERATED_NAMES = set("""m self platform Signal Module Mux Cat Const signed unsigned ClockDomain ClockSignal ResetSignal
    ResetInserter Array Memory Instance ports elaborate clk rst _sigs _state_sigs _memories _create_domain _submodules
    range round len int bool max min""".split())

PortKey = tuple[str, str]
WireNames = dict[PortKey, str]


def wire_labels(edges: list) -> WireNames:
    """Index the first nonempty label on any branch of each logical signal."""
    labels = {}
    for edge in edges:
        label = (edge.get("data") or {}).get("wireName")
        if label:
            labels.setdefault((edge["source"], edge["sourceHandle"]), sanitize_identifier(str(label)))
    return labels


def physical_output_signal_name(node_id: str, port: dict, handle_id: str, labels: WireNames) -> str:
    label = labels.get((node_id, port["id"]))
    return label + handle_id[len(port["id"]):] if label else output_signal_name(node_id, handle_id)


def inport_signal_name(node: dict, port: dict, handle_id: str, labels: WireNames) -> str:
    label = labels.get((node["id"], port["id"]))
    base = label or sanitize_identifier(node["data"].get("name", node["id"]))
    return base + handle_id[len(port["id"]):]


class GraphIndex:
    """One scope's lookups. Rebuild for a new graph, never attach to serialized IR."""

    def __init__(self, nodes: list, edges: list):
        self.nodes = {node["id"]: node for node in nodes}
        self.edges = edges
        self.labels = wire_labels(edges)
        self.inputs = {(n["id"], p["id"]): p for n in nodes for p in n["data"].get("inputPorts", [])}
        self.outputs = {(n["id"], p["id"]): p for n in nodes for p in n["data"].get("outputPorts", [])}

    @cached_property
    def output_names(self) -> WireNames:
        names = {}
        for (nid, _), port in self.outputs.items():
            node = self.nodes[nid]
            for physical in expand_port(port):
                handle = physical["handleId"]
                names[nid, handle] = (inport_signal_name(node, port, handle, self.labels)
                                      if node["data"]["id"] == "inPort" else
                                      physical_output_signal_name(nid, port, handle, self.labels))
        return names

    @cached_property
    def output_port_names(self) -> dict[str, dict]:
        """The signals of the module's own outputs, each with its port."""
        return {sanitize_identifier(node["data"].get("name", node["id"])) + physical["handleId"][len(port["id"]):]: port
                for node in self.nodes.values() if node["data"].get("id") == "outPort"
                for port in node["data"].get("inputPorts", []) for physical in expand_port(port)}

    @cached_property
    def aliases(self) -> dict:
        return _readable_port_names(self)

    def signal_map(self, child_outputs: WireNames) -> WireNames:
        """Map each physical input to a class attribute, child attribute or local net."""
        drivers = {}
        for edge in self.edges:
            src, dst = edge["source"], edge["target"]
            source = self.outputs[src, edge["sourceHandle"]]
            target = self.inputs[dst, edge["targetHandle"]]
            boundary = self.nodes[src]["data"]["id"] == "inPort"
            for left, right in zip(expand_port(source), expand_port(target), strict=True):
                key = (src, left["handleId"])
                raw = child_outputs.get(key, self.output_names[key])
                drivers[dst, right["handleId"]] = f"self.{raw}" if boundary else raw
        return drivers


def _readable_port_names(scope: GraphIndex) -> dict:
    """Allocate readable aliases without replacing stable IDs or existing signals."""
    nodes = scope.nodes.values()
    reserved = {"clk", "rst", *scope.output_names.values(), *scope.output_port_names}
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


def build_signal_info_map(nodes: list, edges: list) -> dict:
    """Map generated names and aliases to their original port formats."""
    scope = GraphIndex(nodes, edges)
    info = dict(scope.output_port_names)
    for direction, ports in (("input", scope.inputs), ("output", scope.outputs)):
        for (nid, _), port in ports.items():
            for physical in expand_port(port):
                handle = physical["handleId"]
                alias = scope.aliases.get((nid, direction, handle))
                if alias:
                    info[alias] = port
                if direction == "output":
                    info[scope.output_names[nid, handle]] = port
    return info


def topological_sort(nodes: list, edges: list) -> list[str]:
    """
    Kahn's algorithm.
    Verified stateful outputs are registered values, so dependencies from them
    do not create combinational ordering constraints.
    Raises ValueError only on purely combinatorial cycles.
    """
    return analyze_topological_sort(nodes, edges)


def get_param_value(node: dict, param_id: str):
    """Read a validated parameter. Defaults come only from the block catalog, so lowering cannot disagree with it."""
    return parameter_value(node["data"], param_id)


def amaranth_shape(port: dict) -> str:
    """The shape of each physical signal of a port."""
    form = port_format(port)
    return f"{'signed' if form.signed else 'unsigned'}({form.width})"


def expand_port(port: dict) -> list[dict]:
    """
    Expand a logical port into physical handle descriptors.

    Mirrors the frontend's expandPort() in src/lib/PortExpansion.ts.

    Returns a list of {"handleId": str, "port": dict}.
    """
    base = port["id"]
    form = port_format(port)
    is_complex, para = form.complex, form.lanes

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
    for n in nodes:
        if block_requires_clock(n["data"]):
            return True
    return False
