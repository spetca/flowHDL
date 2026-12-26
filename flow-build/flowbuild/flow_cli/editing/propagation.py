"""Types follow the wires: the same rules as the editor's TypePropagation.ts, PortRebuilder.ts and MemoryConfiguration.ts.

``scripts/test_cli_editing.py`` draws random graphs here and through the editor's code and compares every port.
Change both together. Nothing here changes its arguments, so a rejected edit needs no undo.
"""
from __future__ import annotations

from collections.abc import Callable
from copy import deepcopy
from dataclasses import dataclass, field
import json
import math

from flow_cli.editing.library import block_library
from flow_compiler.block_contracts import get_block_contract_catalog
from flow_compiler.port_order import ordered_ports
from flow_compiler.signals import descriptor, fmt, port_format, signal_format, with_format
from flow_compiler.type_inference import SIGNED, OutputType, accepts, infer_outputs

WHOLE_FORMAT = {"mux", "bitwise_binary", "realImagToComplex", "lanePack"}
ANY_COMPLEXITY = {"binary_add", "binary_subtract", "binary_multiply"}
CONTROL_DESCRIPTIONS = {"enable": "Clock enable; low holds the stored values", "reset": "Synchronous active-high local reset"}


def block_kind(data: dict) -> str:
    return "module" if data.get("graph") else data["id"]


def contract_of(data: dict) -> dict:
    return get_block_contract_catalog()["blocks"].get(block_kind(data)) or {}


def parameter_values(params: list, contract: dict) -> dict:
    stated = {item["id"]: item.get("value") for item in params}
    return {name: stated.get(name, spec.get("default")) for name, spec in contract.get("parameters", {}).items()}


def is_pinned(data: dict) -> bool:
    """A linked library is a pinned snapshot, so its interface never follows the design around it."""
    return (data.get("libraryLink") or {}).get("state") == "linked"


def normal(signal: dict) -> dict:
    return descriptor(signal_format(signal))


def typed(port: dict, signal: dict) -> dict:
    return {**port, "signal": normal(signal)}


def same_type(a: dict, b: dict) -> bool:
    return normal(a["signal"]) == normal(b["signal"])


# ---------------------------------------------------------------- ports that parameters decide
def _whole(value) -> int:
    try:
        return math.floor(float(value) + 0.5)
    except (TypeError, ValueError, OverflowError):
        return 0


def _ram_role(memory: dict, index: int) -> str:
    if any(access["address"] == index for access in memory["writes"] + memory["reads"]):
        return "address"
    return "data" if any(write["data"] == index for write in memory["writes"]) else "enable"


def ram_input_ports(contract: dict, params: list, ports: list) -> list:
    """Addresses and controls are constraints. They never follow a wire."""
    stated = {item["id"]: item.get("value") for item in params}
    depth = _whole(stated.get("depth", 0))
    if depth < 1:
        depth = len(str(stated.get("words", "0,0,0,0")).split(","))
    widths = {"address": max(1, (depth - 1).bit_length()), "enable": 1}
    roles = [_ram_role(contract["memory"], index) for index in range(len(ports))]
    return [port if role == "data" else {**port, "signal": descriptor(fmt(widths[role], signed=False))}
            for port, role in zip(ports, roles)]


def rebuilt_ports(data: dict, params: list) -> dict:
    """The port lists that new parameters ask for. A port that stays keeps its format."""
    contract = contract_of(data)
    if not contract or data.get("graph"):
        return {}
    if "memory" in contract:
        return {"inputPorts": ram_input_ports(contract, params, data["inputPorts"])}
    interface, values = contract["interface"], parameter_values(params, contract)
    if data["id"] == "rom":  # The editor leaves the width of the address to the designer. No command sets the type of an input.
        width = max(1, (len(str(values["words"]).split(",")) - 1).bit_length())
        data = {**data, "inputPorts": [port if port["id"] in interface["controlInputs"] else
                                       {**port, "signal": descriptor(fmt(width, signed=False))} for port in data["inputPorts"]]}

    def counted(stated, prefix, side):
        if not isinstance(stated, dict):
            return None
        spec = contract["parameters"][stated["parameter"]]
        low, high = spec.get("minimum", 1), spec.get("maximum", 1)
        count = max(low, min(high, _whole(values[stated["parameter"]]) or low))
        library = block_library()["blocks"][data["id"]]["template"][side]
        existing = {port["id"]: port for port in [*library, *data[side]]}
        direction = "Input" if side == "inputPorts" else "Output"
        return [deepcopy(existing.get(f"{prefix}_{i}")) or {**deepcopy(library[-1]), "id": f"{prefix}_{i}",
                "name": f"{prefix}_{i}", "description": f"{direction} {i}"} for i in range(count)]

    controls = interface["controlInputs"]
    inputs = counted(interface.get("dataInputs"), "din", "inputPorts")
    outputs = counted(interface.get("dataOutputs"), "dout", "outputPorts")
    result = {} if outputs is None else {"outputPorts": outputs}
    if inputs is None and not any(spec["presentWhen"] for spec in controls.values()):
        return result
    present = []
    for name, spec in controls.items():
        if spec["presentWhen"] and values[spec["presentWhen"]] is not True:
            continue
        current = next((port for port in data["inputPorts"] if port["id"] == name), None)
        selects = name == "sel" and inputs is not None
        if current and not selects:
            present.append(current)
            continue
        # A selector has exactly the bits that its number of inputs needs.
        width = (len(inputs) - 1).bit_length() if selects else spec["minimumWidth"]
        present.append({"id": name, "name": name, "description": CONTROL_DESCRIPTIONS.get(name, ""),
                        "minWidth": spec["minimumWidth"], "maxWidth": spec["maximumWidth"], **(current or {}),
                        "signal": descriptor(fmt(width, signed=spec["signed"]))})
    if inputs is None:
        inputs = [port for port in data["inputPorts"] if port["id"] not in controls]
    result["inputPorts"] = ordered_ports([*inputs, *present])
    return result


# ---------------------------------------------------------------- types of one block
def _number(value) -> float:
    try:
        return float(value)
    except (TypeError, ValueError):
        return math.nan


def _input_factors(rule: str, values: dict, params: list) -> tuple:
    if rule == "integer_gain":
        return (_number(values["gain"]),)
    if rule != "fir_declared_output":
        return (1,) if rule == "accumulate" else ()
    stated = any(item["id"] == "coefficientFractionBits" for item in params)
    scale = 2 ** _number(values["coefficientFractionBits"]) if stated else 1
    quantized = [_number(text) * scale for text in str(values["coefficients"]).split(",")]
    return tuple(0 if abs(value) <= 0.5 else value for value in quantized)


def data_inputs(data: dict) -> list:
    """The inputs that take part in the type rule, in port order."""
    interface = contract_of(data).get("interface", {})
    other = {**interface.get("controlInputs", {}), **interface.get("optionalInputs", {})}
    return [port for port in data["inputPorts"] if port["id"] not in other]


def assumed_inputs(data: dict, known: Callable[[dict], bool]) -> list:
    """Input ports where each one without a known type takes what the rule needs from one that has it.

    An open input still has its library format, which says nothing about the design.
    """
    contract = contract_of(data)
    inputs = data_inputs(data)
    like = next((port for port in inputs if known(port)), None)
    if like is None or "memory" in contract:
        return data["inputPorts"]
    rule, reference = contract.get("inferenceRule", ""), like["signal"]
    free = {port["id"] for port in inputs if not known(port)}

    def assumed(port):
        own = port["signal"]["type"]
        kind = reference["type"] if rule in WHOLE_FORMAT else {**own, "complexity":
            own["complexity"] if rule in ANY_COMPLEXITY else reference["type"]["complexity"]}
        return typed(port, {"type": kind, "timing": reference["timing"]})

    return [assumed(port) if port["id"] in free else port for port in data["inputPorts"]]


def open_inputs_that_fit(data: dict, wired: set, inputs: list) -> list:
    """An open input takes any wire that suits the parameters, so its library type is no error."""
    if data["id"] not in ("bitSlice", "laneUnpack"):
        return inputs
    values = parameter_values(data["params"], contract_of(data))

    def fitting(port):
        form = port_format(port)
        if data["id"] == "bitSlice":
            return with_format(port, width=max(form.width, _whole(values["hi"]) + 1))
        count = _whole(values["count"])
        return port if count < 1 or form.lanes % count == 0 else with_format(port, lanes=count)

    return [port if port["id"] in wired else fitting(port) for port in inputs]


def _inferred(data: dict, wired: set | None = None) -> list[OutputType] | None:
    contract = contract_of(data)
    if not contract:
        return None
    try:
        if wired is not None:
            data = {**data, "inputPorts": assumed_inputs(data, lambda port: port["id"] in wired)}
        values = parameter_values(data["params"], contract)
        rule = contract["inferenceRule"]
        outputs = infer_outputs(rule, values, [port["signal"] for port in data_inputs(data)],
                                [port["signal"] for port in data["outputPorts"]], _input_factors(rule, values, data["params"]))
    except (ValueError, TypeError, KeyError, IndexError, OverflowError):
        return None  # Inputs that do not fit together change nothing. Validation explains them.
    if any(output.signal["type"]["scalar"]["width"] < 1 for output in outputs or []):
        return None
    return outputs


@dataclass
class _Origins:
    """What decides whether an output format was the designer's choice."""
    wired_before: set
    wired: set
    follow: bool = False  # Ignore choices, to find the types that the design asks for by itself.
    # For a block that closes a feedback loop: its inputs from outside, and its outputs without any choice.
    loop: tuple[set, list] | None = None


def _derived_outputs(before: dict, after: dict, origins: _Origins) -> list:
    """Outputs follow the new inputs, except that a format the designer chose stays while the block accepts it."""
    following = _inferred(after, origins.wired)
    if not following:
        return after["outputPorts"]
    earlier = [types for types in (_inferred(before), _inferred(before, origins.wired_before)) if types is not None]
    outside = _inferred(before, origins.loop[0]) if origins.loop else None
    result = []
    for index, port in enumerate(after["outputPorts"]):
        if index >= len(following):
            result.append(port)
            continue
        output, declared = following[index], port["signal"]

        def deviates(types):
            return index < len(types) and accepts(types[index], declared) and not same_type(port, typed(port, types[index].signal))

        chosen = not origins.follow and (bool(earlier) and all(map(deviates, earlier)) or
            bool(outside) and deviates(outside) and not same_type(port, origins.loop[1][index]))
        signal = output.signal
        if chosen:
            scalar = signal["type"]["scalar"]
            if output.freedom == SIGNED:  # Here the choice is the sign. The width follows the inputs.
                scalar = {**scalar, "signed": True}
            elif accepts(output, declared):
                scalar = declared["type"]["scalar"]
            signal = {**signal, "type": {**signal["type"], "scalar": scalar}}
        new = typed(port, signal)
        result.append(port if same_type(port, new) else new)
    return result


def with_derived(before: dict, after: dict, origins: _Origins) -> dict:
    return after if after.get("graph") else {**after, "outputPorts": _derived_outputs(before, after, origins)}


def _with_inputs(before: dict, types: dict, origins: _Origins) -> dict:
    """Take the new types of some inputs and work out everything else in the block."""
    if is_pinned(before):
        return before
    contract = contract_of(before)
    memory = contract.get("memory")
    current = ram_input_ports(contract, before["params"], before["inputPorts"]) if memory else before["inputPorts"]
    inputs = []
    for index, port in enumerate(current):
        source = types.get(port["id"])
        if source is not None and not (memory and _ram_role(memory, index) != "data") and not same_type(port, source):
            port = typed(port, source["signal"])
        inputs.append(port)
    if before.get("graph") and not all(map(same_type, inputs, before["inputPorts"])):
        return _with_interior({**before, "inputPorts": inputs})
    return with_derived(before, {**before, "inputPorts": inputs}, origins)


def outputs_from_inside(data: dict) -> list:
    """The outer output ports of a subsystem, with the types of the output blocks inside it."""
    sinks = {node["id"]: node["data"]["inputPorts"][0] for node in data["graph"]["nodes"] if node["data"]["id"] == "outPort"}
    result = []
    for port in data["outputPorts"]:
        inner = sinks.get((port.get("boundaryRef") or {}).get("nodeId"))
        result.append(port if inner is None or same_type(port, inner) else typed(port, inner["signal"]))
    return result


def _with_interior(data: dict) -> dict:
    """Pass a subsystem's new input types through the graph inside it."""
    outer = {port["boundaryRef"]["nodeId"]: port for port in data["inputPorts"] if port.get("boundaryRef")}
    changed, nodes = [], []
    for node in data["graph"]["nodes"]:
        port = outer.get(node["id"]) if node["data"]["id"] == "inPort" else None
        if port is not None and not same_type(node["data"]["outputPorts"][0], port):
            changed.append(node["id"])
            node = {**node, "data": {**node["data"], "outputPorts": [typed(node["data"]["outputPorts"][0], port["signal"])]}}
        nodes.append(node)
    data = {**data, "graph": {**data["graph"], "nodes": propagate(nodes, data["graph"]["edges"], changed)}}
    return {**data, "outputPorts": outputs_from_inside(data)}


# ---------------------------------------------------------------- types of a graph
def _handles(edges) -> set:
    return {edge["targetHandle"] for edge in edges}


def _downstream(wires: list, starts) -> list[str]:
    """The blocks downstream of ``starts``, each after its drivers except where a feedback loop closes."""
    targets: dict[str, list] = {}
    for edge in wires:
        targets.setdefault(edge["source"], []).append(edge["target"])
    visited, finished = set(), []
    for start in starts:
        if start in visited:
            continue
        visited.add(start)
        stack = [(start, iter(targets.get(start, ())))]
        while stack:
            target = next(stack[-1][1], None)
            if target is None:
                finished.append(stack.pop()[0])
            elif target not in visited:
                visited.add(target)
                stack.append((target, iter(targets.get(target, ()))))
    return finished[::-1]


def _loop_groups(wires: list, order: list[str]) -> list[list[str]]:
    """Split ``order`` into groups, drivers first. Blocks share a group if a feedback loop connects them."""
    sources: dict[str, list] = {name: [] for name in order}
    for edge in wires:
        if edge["source"] in sources and edge["target"] in sources:
            sources[edge["target"]].append(edge["source"])
    grouped, groups = set(), []
    for first in order:
        if first in grouped:
            continue
        grouped.add(first)
        group = [first]
        for name in group:  # Grows while it runs.
            for source in sources[name]:
                if source not in grouped:
                    grouped.add(source)
                    group.append(source)
        groups.append(group)
    return groups


@dataclass
class _Propagation:
    edges: list
    added: dict | None
    original: dict
    wires: list = field(init=False)
    state: dict = field(init=False)
    affected: set = field(init=False)
    incoming: dict = field(init=False)

    def __post_init__(self):
        self.wires = [edge for edge in self.edges if edge["source"] in self.original and edge["target"] in self.original]
        self.state = dict(self.original)

    def run(self, changed) -> dict:
        order = _downstream(self.wires, [name for name in changed if name in self.original])
        self.affected = set(order)
        self.incoming = {name: [] for name in order}
        for edge in self.wires:
            if edge["target"] in self.incoming:
                self.incoming[edge["target"]].append(edge)
        for group in _loop_groups(self.wires, order):
            self._group(group)
        return self.state

    def _update(self, name, open_wires, loop=None):
        """Update one block. A wire that is still open brings no type, so the block assumes one."""
        edges = self.incoming[name]
        sources = [edge for edge in edges if edge["source"] in self.affected or edge is self.added]
        self._step(name, self.state, sources, open_wires, _Origins(
            _handles(edge for edge in edges if edge is not self.added), _handles(edges), loop=loop))

    def _step(self, name, current, sources, open_wires, origins):
        before, types = self.original[name], {}
        for edge in sources:
            if id(edge) not in open_wires:
                for port in current[edge["source"]]["outputPorts"]:
                    if port["id"] == edge["sourceHandle"]:
                        types[edge["targetHandle"]] = port
                        break
        waiting = _handles(edge for edge in sources if id(edge) in open_wires)
        if waiting:
            inputs = [typed(port, types[port["id"]]["signal"]) if port["id"] in types else port for port in before["inputPorts"]]
            for port in assumed_inputs({**before, "inputPorts": inputs},
                                       lambda port: port["id"] in origins.wired and port["id"] not in waiting):
                if port["id"] in waiting:
                    types[port["id"]] = port
        if types:
            current[name] = _with_inputs(before, types, origins)

    @staticmethod
    def _settle(path, closing, current, visit):
        """Go round a loop until its types settle, or keep the first round."""
        def go_round(open_wires):
            for name in path:
                visit(name, open_wires)
            return json.dumps([[port["signal"] for side in ("inputPorts", "outputPorts") for port in current[name][side]]
                               for name in path], sort_keys=True)
        last = go_round(closing)
        opened = {name: current[name] for name in path}
        for _ in range(len(closing) + 1):  # Each round carries a type over at least one more closing wire.
            now = go_round(frozenset())
            if now == last:
                return
            last = now
        current.update(opened)

    def _group(self, group):
        members = set(group)
        inside = [edge for edge in self.wires if edge["source"] in members and edge["target"] in members]
        if not inside:
            self._update(group[0], frozenset())
            return
        enters = [name for name in group if any(
            edge["targetHandle"] == port["id"] and edge["source"] not in members
            for port in data_inputs(self.original[name]) for edge in self.incoming[name])]
        path = _downstream(inside, [*enters, *group])
        position = {name: index for index, name in enumerate(path)}
        closing = {id(edge) for edge in inside if position[edge["source"]] >= position[edge["target"]]}

        # The loop as it was, had the designer chosen nothing.
        natural, earlier = dict(self.original), [edge for edge in inside if edge is not self.added]

        def follow(name, open_wires):
            wired = _handles(edge for edge in self.incoming[name] if edge is not self.added)
            self._step(name, natural, [edge for edge in earlier if edge["target"] == name], open_wires,
                       _Origins(wired, wired, follow=True))

        def update(name, open_wires):
            own = self.incoming[name]
            closes = any(id(edge) in closing for edge in own)
            entering = _handles(edge for edge in own if edge is not self.added and id(edge) not in closing)
            self._update(name, open_wires, (entering, natural[name]["outputPorts"]) if closes else None)

        self._settle(path, closing, natural, follow)
        self._settle(path, closing, self.state, update)


def propagate(nodes: list, edges: list, changed, added: dict | None = None) -> list:
    """Update every block downstream of ``changed``. ``added`` is the wire in ``edges`` that was just drawn.

    Types enter a feedback loop from outside and go round until they settle. A loop that adds bits on every round
    has no solution, so its closing wire disagrees and the check points at it: the loop needs a Quantize block.
    """
    state = _Propagation(edges, added, {node["id"]: node["data"] for node in nodes}).run(changed)
    return [node if state[node["id"]] is node["data"] else {**node, "data": state[node["id"]]} for node in nodes]


def connected(nodes: list, edges: list, wire: dict) -> list:
    """The nodes after drawing ``wire``, which ``edges`` does not hold yet."""
    return propagate(nodes, [*edges, wire], [wire["target"]], wire)


def edited(nodes: list, edges: list, node_id: str, patch: dict) -> list:
    """The nodes after a change of one block's ``params``, ``inputPorts`` or ``outputPorts``."""
    node = next(node for node in nodes if node["id"] == node_id)
    after = {**node["data"], **patch}
    if "params" in patch or "inputPorts" in patch:
        wired = _handles(edge for edge in edges if edge["target"] == node_id)
        after = with_derived(node["data"], after, _Origins(wired, wired))
    return propagate([{**item, "data": after} if item is node else item for item in nodes], edges, [node_id])


# ---------------------------------------------------------------- parameters of a subsystem
def bound(nodes: list, edges: list, scope: list) -> tuple[list, list]:
    """Give every block the value of the subsystem parameter that it names, at all levels."""
    values = {item["id"]: item.get("value") for item in scope}
    for node_id in [node["id"] for node in nodes]:
        data = next(node["data"] for node in nodes if node["id"] == node_id)
        params = [{**item, "value": values[item["parameter"]]} if item.get("parameter") in values else item
                  for item in data.get("params") or []]
        if params != (data.get("params") or []):
            nodes = edited(nodes, edges, node_id, {"params": params, **rebuilt_ports(data, params)})
            data = next(node["data"] for node in nodes if node["id"] == node_id)
            edges = without_lost_ports(node_id, data, edges)
        if data.get("graph"):
            inner = data["graph"]
            new_nodes, new_edges = bound(inner["nodes"], inner["edges"], data.get("params") or [])
            if (new_nodes, new_edges) != (inner["nodes"], inner["edges"]):
                after = {**data, "graph": {**inner, "nodes": new_nodes, "edges": new_edges}}
                after["outputPorts"] = outputs_from_inside(after)
                moved = after["outputPorts"] != data["outputPorts"]
                nodes = [{**node, "data": after} if node["id"] == node_id else node for node in nodes]
                if moved:
                    nodes = propagate(nodes, edges, [node_id])
    return nodes, edges


def without_lost_ports(node_id: str, data: dict, edges: list) -> list:
    """The wires that still end at a port of this block."""
    inputs, outputs = ({port["id"] for port in data[side]} for side in ("inputPorts", "outputPorts"))
    return [edge for edge in edges if (edge["target"] != node_id or edge["targetHandle"] in inputs)
            and (edge["source"] != node_id or edge["sourceHandle"] in outputs)]
