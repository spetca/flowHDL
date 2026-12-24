"""Report where signals that a block combines have taken different numbers of clocks to arrive.

The analysis is advice. It never changes the hardware and never rejects a design.

It follows every path separately, because one subsystem can delay its inputs by different amounts. An arrival is the
earliest clock on which a change at an origin can reach a wire. Origins are the inputs of the design, and also each
feedback loop or stored value, since nothing fixes the age of what those hold. Two wires are compared by the origins
that they share. Wires that share none are compared as if the inputs of the design arrive together.
"""
from dataclasses import dataclass, field

from flow_compiler.block_contracts import get_block_contract_catalog
from flow_compiler.graph_analysis import strong_components

ALIGNED, OFFSET, INTENTIONAL, UNKNOWN = "aligned", "offset", "intentional", "unknown"
INTENT_KEY = "intentionalOffset"  # On a block in a saved project. It holds the offset that the designer accepted.

# A gated register delays by samples of its enable, not by clocks, so each enable counts on its own.
CLOCKS = ""
# How often each clock or enable has to pass, as sorted (counter, count) pairs.
Delay = tuple[tuple[object, int], ...]
# Alternatives of which none is earlier in every count. An empty set means that the arrival is not known.
Arrivals = frozenset[Delay]
NOW: Arrivals = frozenset([()])
NOT_KNOWN: Arrivals = frozenset()
MAXIMUM_ALTERNATIVES = 8

Net = tuple[tuple[str, ...], str]  # A block's path and its output port.

# Input positions that a memory uses together, and the read address of each output.
MEMORY_ACCESSES = {"ram": [(0, 1, 2)], "simpleDualRAM": [(0, 1, 3)], "dualRAM": [(0, 1, 3)],
                   "trueDualRAM": [(0, 1, 4), (2, 3, 5)]}
MEMORY_READS = {"ram": [(0,)], "simpleDualRAM": [(2,)], "dualRAM": [(2,), (0,)],
                "trueDualRAM": [(0,), (2,), (0, 2, 4, 5)]}


@dataclass
class _Block:
    path: tuple[str, ...]
    data: dict
    drivers: dict[str, Net]
    in_library: bool


@dataclass
class _Wire:
    """What can be said about the age of a value. `stored` lists design inputs that act on it through a state."""
    direct: dict[Net, Arrivals] = field(default_factory=dict)
    stored: dict[Net, Arrivals] = field(default_factory=dict)


def _add(a: Delay, b: Delay, sign: int = 1) -> Delay:
    if not a or not b:
        return a if not b else b if sign > 0 else tuple((counter, -count) for counter, count in b)
    total = dict(a)
    for counter, count in b:
        total[counter] = total.get(counter, 0) + sign * count
    return tuple(sorted(((counter, count) for counter, count in total.items() if count), key=repr))


def _earliest(*sets: Arrivals) -> Arrivals:
    if any(not item for item in sets):
        return NOT_KNOWN
    every = frozenset().union(*sets)
    if len(every) == 1:
        return every
    kept = frozenset(item for item in every if not any(
        other != item and all(count >= 0 for _, count in _add(item, other, -1)) for other in every))
    return kept if len(kept) <= MAXIMUM_ALTERNATIVES else NOT_KNOWN


def _later(arrivals: Arrivals, delay: Delay | None) -> Arrivals:
    return NOT_KNOWN if delay is None else frozenset(_add(item, delay) for item in arrivals)


def _merge(into: dict[Net, Arrivals], more: dict[Net, Arrivals], delay: Delay | None) -> bool:
    changed = False
    for origin, arrivals in more.items():
        late = _later(arrivals, delay)
        merged = _earliest(into[origin], late) if origin in into else late
        if merged != into.get(origin):
            into[origin] = merged
            changed = True
    return changed


def _parameters(data: dict) -> dict:
    contract = get_block_contract_catalog()["blocks"][data["id"]]
    return {**{name: spec.get("default") for name, spec in contract["parameters"].items()},
            **{item["id"]: item["value"] for item in data.get("params", [])}}


def _flatten(graph: dict) -> tuple[list[_Block], set[Net], dict]:
    """List the primitives of every subsystem instance, each input with the primitive output that drives it."""
    levels = {}  # Graph path -> (nodes by id, source of each wired input)
    pending = [((), graph, False)]
    primitives = []
    while pending:
        path, level, in_library = pending.pop()
        nodes = {node["id"]: node["data"] for node in level["nodes"]}
        levels[path] = nodes, {(edge["target"], edge["targetHandle"]): (edge["source"], edge["sourceHandle"])
                               for edge in level["edges"]}
        for node_id, data in nodes.items():
            if data.get("graph"):
                linked = (data.get("libraryLink") or {}).get("state") == "linked"
                pending.append(((*path, node_id), data["graph"], in_library or linked))
            elif not path or data["id"] not in ("inPort", "outPort"):
                primitives.append((path, node_id, data, in_library))

    def driver(path, target, handle) -> Net | None:
        """Follow a wire backwards through subsystem boundaries, where it only changes its name."""
        while True:
            nodes, sources = levels[path]
            if (target, handle) not in sources:
                return None
            source, output = sources[target, handle]
            data = nodes[source]
            if data.get("graph"):
                ref = next(port["boundaryRef"] for port in data["outputPorts"] if port["id"] == output)
                path, target, handle = (*path, source), ref["nodeId"], ref["portId"]
            elif data["id"] == "inPort" and path:
                path, target = path[:-1], path[-1]
                handle = next(port["id"] for port in levels[path][0][target]["inputPorts"]
                              if port["boundaryRef"]["nodeId"] == source)
            else:
                return (*path, source), output

    blocks = []
    for path, node_id, data, in_library in primitives:
        drivers = {port["id"]: driver(path, node_id, port["id"]) for port in data.get("inputPorts", [])}
        blocks.append(_Block((*path, node_id), data, {port: net for port, net in drivers.items() if net}, in_library))
    inputs = {(block.path, port["id"]) for block in blocks if block.data["id"] == "inPort"
              for port in block.data["outputPorts"]}
    return blocks, inputs, levels


class _Analysis:
    def __init__(self, graph: dict):
        self.blocks, self.inputs, self.levels = _flatten(graph)
        self.constants = {(block.path, port["id"]): _parameters(block.data).get("value", 0) for block in self.blocks
                          if block.data["id"] in ("constant", "ground") for port in block.data["outputPorts"]}
        # A black box without inputs still produces values of its own.
        self.sources = {(block.path, port["id"]) for block in self.blocks if not block.drivers
                        and block.data["id"] == "blackbox" for port in block.data["outputPorts"]}
        # Output -> (driving output, delay, whether a stored value separates them)
        self.paths: dict[Net, list[tuple[Net, Delay | None, bool]]] = {}
        for block in self.blocks:
            self._add_paths(block)
        self.wires: dict[Net, _Wire] = {}
        self.loop: dict[Net, int] = {}
        self._propagate()

    def _add_paths(self, block: _Block) -> None:
        kind, ids = block.data["id"], [port["id"] for port in block.data.get("inputPorts", [])]
        latency = get_block_contract_catalog()["blocks"][kind]["timing"]["latency"]
        parameters = _parameters(block.data)
        count = latency["value"] if latency["kind"] == "fixed" else \
            parameters[latency["parameter"]] if latency["kind"] == "parameter" else None
        delay: Delay | None = None if count is None else ((CLOCKS, count),) if count else ()
        if parameters.get("useClockEnable") and count:
            enable = block.drivers.get("enable")
            if enable in self.constants:
                delay = delay if self.constants[enable] else None  # Never enabled, so nothing arrives.
            else:
                delay = ((enable, count),)
        data = [port for port in ids if port in block.drivers and port not in ("enable", "reset")]
        for index, output in enumerate(block.data.get("outputPorts", [])):
            if kind in MEMORY_READS:
                direct = {ids[position] for position in MEMORY_READS[kind][index]}
            else:
                direct = set() if kind in ("accumulator", "nco") or count is None else set(data)
            self.paths[block.path, output["id"]] = [
                (block.drivers[port], delay, port not in direct) for port in data]

    def _propagate(self) -> None:
        forward: dict[Net, list[Net]] = {net: [] for net in self.paths}
        for net, paths in self.paths.items():
            for source, _, _ in paths:
                forward[source].append(net)
        for number, (members, is_loop) in enumerate(strong_components(forward)):
            if is_loop:
                self.loop.update(dict.fromkeys(members, number))
                self._enter_loop(members)
                continue
            net, = members
            wire = self.wires[net] = _Wire()
            if net in self.inputs or net in self.sources:
                wire.direct[net] = NOW
            for source, delay, is_stored in self.paths[net]:
                self._pass_on(self.wires[source], wire, delay, is_stored)
            if self.paths[net] and all(is_stored for *_, is_stored in self.paths[net]):
                wire.direct[net] = NOW

    def _pass_on(self, source: _Wire, target: _Wire, delay: Delay | None, is_stored: bool) -> None:
        _merge(target.direct if not is_stored else target.stored,
               source.direct if not is_stored else {origin: item for origin, item in source.direct.items()
                                                    if origin in self.inputs}, delay)
        _merge(target.stored, source.stored, delay)

    def _enter_loop(self, members: list[Net]) -> None:
        """Values in a loop depend on all of their history, so the loop itself becomes their origin."""
        inside = set(members)
        followers: dict[Net, list[tuple[Net, Delay | None]]] = {net: [] for net in members}
        for net in members:
            self.wires[net] = _Wire()
            for source, delay, _ in self.paths[net]:
                if source in inside:
                    followers[source].append((net, delay))
                else:
                    self._pass_on(self.wires[source], self.wires[net], delay, True)
        reference = min(members, key=repr)
        self.wires[reference].direct[reference] = NOW
        pending = list(members)
        while pending:
            net = pending.pop()
            for target, delay in followers[net]:
                changed = _merge(self.wires[target].direct, self.wires[net].direct, delay)
                if _merge(self.wires[target].stored, self.wires[net].stored, delay) or changed:
                    pending.append(target)

    def label(self, net: Net) -> str:
        """The name of an origin or enable, with the subsystems that contain it."""
        names = []
        for depth, node_id in enumerate(net[0]):
            names.append(self.levels[net[0][:depth]][0][node_id].get("name") or node_id)
        return "/".join(names)

    def compare(self, a: Net, b: Net) -> tuple[str, Delay, Net | None]:
        """State of two wires, how much later `b` is, and the origin that shows it."""
        left, right = self.wires[a].direct, self.wires[b].direct
        unknown = False
        for origin in sorted(left.keys() & right.keys(), key=repr):
            state, late = _difference(left[origin], right[origin])
            if state == OFFSET:
                return state, late, origin
            unknown |= state == UNKNOWN
        if left.keys() & right.keys():
            return UNKNOWN if unknown else ALIGNED, (), None
        sides = [[arrivals for origin, arrivals in side.items() if origin in self.inputs] for side in (left, right)]
        if not all(sides):
            return UNKNOWN, (), None
        return *_difference(*(_earliest(*side) for side in sides)), None


def _difference(a: Arrivals, b: Arrivals) -> tuple[str, Delay]:
    if a and a == b:
        return ALIGNED, ()
    if len(a) != 1 or len(b) != 1:
        return UNKNOWN, ()
    late = _add(*b, *a, -1)
    # A number of clocks cannot be set against a number of enabled samples.
    return (OFFSET, late) if len(late) == 1 else (UNKNOWN, ())


def _meetings(data: dict) -> list[list[str]]:
    """The inputs that a block combines. Enables and resets act on their own clock."""
    kind, ids = data["id"], [port["id"] for port in data.get("inputPorts", [])]
    if kind in MEMORY_ACCESSES:
        return [[ids[position] for position in group] for group in MEMORY_ACCESSES[kind]]
    if get_block_contract_catalog()["blocks"][kind]["timing"]["latency"]["kind"] == "external":
        return []
    return [[port for port in ids if port not in ("enable", "reset")]]


def amount(count: int, units: str) -> str:
    return f"{count} {units.removesuffix('s') if count == 1 else units}"


def _describe(analysis: _Analysis, block: _Block) -> dict | None:
    names = {port["id"]: port.get("name") or port["id"] for port in block.data.get("inputPorts", [])}
    offsets, unknown, compared = {}, [], False
    own_loop = {analysis.loop.get((block.path, port["id"])) for port in block.data.get("outputPorts", [])} - {None}
    for meeting in _meetings(block.data):
        wired = [(port, block.drivers[port]) for port in meeting if port in block.drivers]
        # A constant has the same value on every clock, so it is never late.
        wired = [(port, net) for port, net in wired if analysis.wires[net].direct or analysis.wires[net].stored]
        for index, (first, a) in enumerate(wired):
            for second, b in wired[index + 1:]:
                compared = True
                back = [port for port, net in ((first, a), (second, b)) if analysis.loop.get(net) in own_loop]
                state, late, origin = (UNKNOWN, (), None) if back else analysis.compare(a, b)
                if state == UNKNOWN:
                    unknown.append((first, second, back))
                if state != OFFSET:
                    continue
                (counter, count), = late
                early, later = (first, second) if count > 0 else (second, first)
                offset = {"port_id": later, "reference_port_id": early, "amount": abs(count),
                          "unit": "clocks" if counter == CLOCKS else "samples",
                          **({"enable": analysis.label(counter)} if counter != CLOCKS else {}),
                          **({"origin": analysis.label(origin)} if origin else {})}
                if offset["amount"] > offsets.get(later, offset)["amount"] or later not in offsets:
                    offsets[later] = offset
    if not compared:
        return None
    if offsets:
        lines = []
        for item in offsets.values():
            late = f"{names[item['port_id']]} arrives " + amount(item["amount"], item["unit"]) \
                + (f" of {item['enable']}" if "enable" in item else "") + f" after {names[item['reference_port_id']]}"
            lines.append(late + (f", measured from {item['origin']}." if "origin" in item
                                 else " if the inputs of the design arrive together."))
        state, message = OFFSET, " ".join(lines)
    elif unknown:
        first, second, back = unknown[0]
        pair = f"{names[first]} and {names[second]}"
        state, message = UNKNOWN, (f"{names[back[0]]} comes back from this block, so its age is a design decision."
            if back else f"{pair} have no fixed difference: a feedback loop, stored value, black box or different "
                         "enables lie between them and the inputs.")
    else:
        state, message = ALIGNED, "All inputs arrive together."
    signature = ";".join(f"{item['port_id']}+{item['amount']}{item['unit'][0]}" for _, item in sorted(offsets.items()))
    return {"node_id": block.path[-1], "node_path": list(block.path), "state": state, "message": message,
            "offsets": list(offsets.values()), "signature": signature, "in_library": block.in_library}


def analyze_alignment(module: dict, accepted: dict[tuple[str, ...], str] | None = None) -> dict:
    """Judge every block that combines signals in a validated design, and list the latency from input to output.

    `accepted` maps the path of a block to the signature of an offset that the designer wants.
    """
    analysis = _Analysis(module["graph"])
    findings = [item for block in analysis.blocks if (item := _describe(analysis, block))]
    for item in findings:
        if item["state"] == OFFSET and (accepted or {}).get(tuple(item["node_path"])) == item["signature"]:
            item["state"] = INTENTIONAL
    outputs = []
    for block in analysis.blocks:
        if block.data["id"] != "outPort" or not block.drivers:
            continue
        net, = block.drivers.values()
        wire = analysis.wires[net]
        for origins, stored in ((wire.direct, False), (wire.stored, True)):
            for origin, arrivals in origins.items():
                if origin in analysis.inputs:
                    outputs.append({"output": block.data["name"], "input": analysis.label(origin), "through_state": stored,
                                    "latency": [[{"count": count, "unit": "clocks" if counter == CLOCKS else "samples",
                                                  **({"enable": analysis.label(counter)} if counter != CLOCKS else {})}
                                                 for counter, count in item] for item in sorted(arrivals, key=repr)]})
    return {"blocks": findings, "paths": outputs}


def accepted_offsets(graph: dict) -> dict[tuple[str, ...], str]:
    """Collect the offsets that the designer accepted in the graph of a saved project."""
    accepted, pending = {}, [((), graph)]
    while pending:
        path, level = pending.pop()
        for node in level["nodes"]:
            data = node.get("data") if isinstance(node, dict) else None
            if not isinstance(data, dict) or "id" not in node:
                continue
            here = (*path, node["id"])
            if isinstance(data.get(INTENT_KEY), str):
                accepted[here] = data[INTENT_KEY]
            if isinstance(data.get("graph"), dict) and isinstance(data["graph"].get("nodes"), list):
                pending.append((here, data["graph"]))
    return accepted
