"""Report where signals that a block combines have taken different numbers of clocks to arrive.

The analysis is advice. It never changes the hardware and never rejects a design.

It follows every path separately, because one subsystem can delay its inputs by different amounts. An arrival is the
earliest clock on which a change at an origin can reach a wire. Origins are the inputs of the design, and also each
signal of a feedback loop and each stored value, since nothing fixes the age of what those hold. Two wires are compared by the origins
that they share. Wires that share none are compared as if the inputs of the design arrive together.
"""
from collections import deque
from dataclasses import dataclass, field
import hashlib
import json

from flow_compiler.block_contracts import get_block_contract_catalog
from flow_compiler.graph_analysis import strong_components

ALIGNED, OFFSET, INTENTIONAL, UNKNOWN = "aligned", "offset", "intentional", "unknown"
INTENT_KEY = "intentionalOffset"  # On a block in a saved project. It holds the offset that the designer accepted.

# A gated register delays by samples of its enable, not by clocks, so each enable counts on its own.
CLOCKS = ""
# What has to pass, in order, as (counter, count) pairs. A gated register before an ungated one is not the same
# delay as after it, because they sample the signal on different clocks.
Delay = tuple[tuple[object, int], ...]
# Alternatives of which none is always earlier. An empty set means that the arrival is not known.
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
# The parameter that decides whether an output shows a word while it is written.
MEMORY_MODES = {"ram": ["mode"], "simpleDualRAM": ["mode"], "dualRAM": ["mode", "writerMode"],
                "trueDualRAM": ["modeA", "modeB", None]}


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


def _then(first: Delay, second: Delay) -> Delay:
    if first and second and first[-1][0] == second[0][0]:
        return (*first[:-1], (first[-1][0], first[-1][1] + second[0][1]), *second[1:])
    return first + second


def _never_later(a: Delay, b: Delay) -> bool:
    """Whether `b` contains every step of `a` in order. Removing steps cannot make a signal arrive later."""
    index, missing = 0, a[0][1] if a else 0
    for counter, count in b:
        if index < len(a) and counter == a[index][0]:
            missing -= count
            if missing <= 0:
                index += 1
                missing = a[index][1] if index < len(a) else 0
    return index == len(a)


def _earliest(*sets: Arrivals) -> Arrivals:
    if any(not item for item in sets):
        return NOT_KNOWN
    every = frozenset().union(*sets)
    if len(every) == 1:
        return every
    kept = frozenset(item for item in every if not any(other != item and _never_later(other, item) for other in every))
    return kept if len(kept) <= MAXIMUM_ALTERNATIVES else NOT_KNOWN


def _later(arrivals: Arrivals, delay: Delay | None) -> Arrivals:
    return NOT_KNOWN if delay is None else frozenset(_then(item, delay) for item in arrivals)


def _merge(into: dict[Net, Arrivals], more: dict[Net, Arrivals], delay: Delay | None) -> dict[Net, Arrivals]:
    """Add arrivals that are `delay` later, and return the ones that changed."""
    changed = {}
    for origin, arrivals in more.items():
        late, known = _later(arrivals, delay), into.get(origin)
        if known is not None and late and late <= known:
            continue
        merged = late if known is None else _earliest(known, late)
        if merged != known:
            into[origin] = changed[origin] = merged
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
        # Nothing is known about the inside of a black box, so its values have an age of their own.
        self.sources = {(block.path, port["id"]) for block in self.blocks if _is_external(block.data)
                        for port in block.data["outputPorts"]}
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
        data = [port for port in _data_inputs(block.data) if port in block.drivers]
        for index, output in enumerate(block.data.get("outputPorts", [])):
            if kind in MEMORY_READS:
                direct = {ids[position] for position in MEMORY_READS[kind][index]}
            else:
                direct = set() if kind in ("accumulator", "nco") or count is None else set(data)
            stored = delay
            if kind in MEMORY_MODES and parameters.get(MEMORY_MODES[kind][index]) != "write_first":
                stored = _then(((CLOCKS, 1),), delay)  # The word can be read one clock after it is written.
            self.paths[block.path, output["id"]] = [
                (block.drivers[port], delay if port in direct else stored, port not in direct) for port in data]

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
        """Values in a loop depend on all of their history, so each signal of the loop is an origin of its own."""
        inside = set(members)
        followers: dict[Net, list[tuple[Net, Delay | None]]] = {net: [] for net in members}
        for net in members:
            self.wires[net] = _Wire(direct={net: NOW})
            for source, delay, _ in self.paths[net]:
                if source in inside:
                    followers[source].append((net, delay))
                else:
                    self._pass_on(self.wires[source], self.wires[net], delay, True)
        # Only what changed goes round again.
        fresh = {net: dict(self.wires[net].stored) for net in members}
        pending = deque(members)
        while pending:
            net = pending.popleft()
            arrivals, fresh[net] = fresh[net], {}
            for target, delay in followers[net]:
                if changed := _merge(self.wires[target].stored, arrivals, delay):
                    if not fresh[target]:
                        pending.append(target)
                    fresh[target].update(changed)

    def label(self, net: Net) -> str:
        """The name of an origin or enable, with the subsystems that contain it."""
        names = []
        for depth, node_id in enumerate(net[0]):
            names.append(self.levels[net[0][:depth]][0][node_id].get("name") or node_id)
        return "/".join(names)

    def compare(self, a: Net, b: Net) -> tuple[bool, list[tuple[int, object, int, list[Net]]]]:
        """Whether a difference is unknown, and the known ones as (sign, counter, count, origins). `b` is later if positive."""
        left, right = self.wires[a].direct, self.wires[b].direct
        shared = sorted(left.keys() & right.keys(), key=repr)
        if shared:
            pairs = [(left[origin], right[origin], [origin]) for origin in shared]
        else:
            sides = [[arrivals for origin, arrivals in side.items() if origin in self.inputs] for side in (left, right)]
            if not all(sides):
                return True, []
            pairs = [(*(_earliest(*side) for side in sides), [])]
        unknown, found = False, {}
        for first, second, origins in pairs:
            late = _difference(first, second)
            if late is None:
                unknown = True
            elif late != NO_DIFFERENCE:
                found.setdefault(late, []).extend(origins)
        return unknown, [(*late, origins) for late, origins in found.items()]


NO_DIFFERENCE = (0, CLOCKS, 0)


def _difference(a: Arrivals, b: Arrivals) -> tuple[int, object, int] | None:
    """How much later `b` is, as (sign, counter, count), or None if no single number can say it."""
    if a and a == b:
        return NO_DIFFERENCE
    if len(a) != 1 or len(b) != 1:
        return None
    (left,), (right,) = a, b
    start = 0
    while start < min(len(left), len(right)) and left[start] == right[start]:
        start += 1
    end = 0
    while end < min(len(left), len(right)) - start and left[-1 - end] == right[-1 - end]:
        end += 1
    left, right = left[start:len(left) - end], right[start:len(right) - end]
    # An extra delay between two samplings by other enables has no fixed effect.
    if (start and end) or len(left) > 1 or len(right) > 1 or len({counter for counter, _ in left + right}) != 1:
        return None
    count = sum(count for _, count in right) - sum(count for _, count in left)
    return (1 if count > 0 else -1), (left or right)[0][0], abs(count)


def _is_external(data: dict) -> bool:
    return get_block_contract_catalog()["blocks"][data["id"]]["timing"]["latency"]["kind"] == "external"


def _data_inputs(data: dict) -> list[str]:
    """Enables and resets of registers act on their own clock. The names mean that only where the block declares them.

    A block without registers uses its enable together with its data.
    """
    contract = get_block_contract_catalog()["blocks"][data["id"]]
    controls = contract["interface"]["controlInputs"].keys() & {"enable", "reset"}
    if contract["timing"]["latency"] == {"kind": "fixed", "value": 0}:
        controls = set()
    return [port["id"] for port in data.get("inputPorts", []) if port["id"] not in controls]


def _meetings(data: dict) -> list[list[str]]:
    """The inputs that a block combines."""
    ids = _data_inputs(data)
    if data["id"] in MEMORY_ACCESSES:
        return [[ids[position] for position in group] for group in MEMORY_ACCESSES[data["id"]]]
    return [ids]


def amount(count: int, units: str) -> str:
    return f"{count} {units.removesuffix('s') if count == 1 else units}"


MAXIMUM_LINES = 4


def _describe(analysis: _Analysis, block: _Block) -> dict | None:
    names = {port["id"]: port.get("name") or port["id"] for port in block.data.get("inputPorts", [])}
    offsets, unknown, compared = [], [], False
    external = _is_external(block.data)
    own_loop = {analysis.loop.get((block.path, port["id"])) for port in block.data.get("outputPorts", [])} - {None}
    for meeting in _meetings(block.data):
        wired = [(port, block.drivers[port]) for port in meeting if port in block.drivers]
        # A constant has the same value on every clock, so it is never late.
        wired = [(port, net) for port, net in wired if analysis.wires[net].direct or analysis.wires[net].stored]
        for index, (first, a) in enumerate(wired):
            for second, b in wired[index + 1:]:
                compared = True
                back = [port for port, net in ((first, a), (second, b)) if analysis.loop.get(net) in own_loop]
                is_unknown, found = (True, []) if back or external else analysis.compare(a, b)
                if is_unknown:
                    unknown.append((first, second, back))
                for sign, counter, count, origins in found:
                    early, later = (first, second) if sign > 0 else (second, first)
                    offsets.append(({
                        "port_id": later, "reference_port_id": early, "amount": count,
                        "unit": "clocks" if counter == CLOCKS else "samples",
                        **({"enable": analysis.label(counter)} if counter != CLOCKS else {}),
                        "origins": [analysis.label(origin) for origin in origins],
                    }, [later, early, count, counter, origins]))
    if not compared:
        return None
    signature = ""
    if offsets:
        # A changed amount, enable or origin is a new decision, also where the message has no room for it.
        exact = json.dumps(sorted((item for _, item in offsets), key=repr))
        signature = hashlib.sha256(exact.encode()).hexdigest()[:16]
        state, message = OFFSET, _offset_message([item for item, _ in offsets], names)
    elif unknown:
        first, second, back = unknown[0]
        state, message = UNKNOWN, (
            "A black box does not say when it needs its inputs." if external
            else f"{names[back[0]]} comes back from this block, so its age is a design decision." if back
            else f"{names[first]} and {names[second]} have no fixed difference: a feedback loop, stored value, black box "
                 "or different enables lie between them and the inputs.")
    else:
        state, message = ALIGNED, "All inputs arrive together."
    return {"node_id": block.path[-1], "node_path": list(block.path), "name": analysis.label((block.path, "")),
            "state": state, "message": message, "offsets": [item for item, _ in offsets], "signature": signature,
            "in_library": block.in_library}


def _offset_message(offsets: list[dict], names: dict[str, str]) -> str:
    """Each late input against the earliest one that it meets, for every origin."""
    largest = {}
    for item in offsets:
        key = item["port_id"], item.get("enable"), tuple(item["origins"])
        if key not in largest or item["amount"] > largest[key]["amount"]:
            largest[key] = item
    lines = [f"{names[item['port_id']]} arrives {amount(item['amount'], item['unit'])}"
             + (f" of {item['enable']}" if "enable" in item else "") + f" after {names[item['reference_port_id']]}"
             + (f", measured from {' and '.join(item['origins'])}." if item["origins"]
                else " if the inputs of the design arrive together.") for item in largest.values()]
    more = len(lines) - MAXIMUM_LINES
    return " ".join(lines[:MAXIMUM_LINES] + ([f"{more} more offsets."] if more > 0 else []))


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
                    outputs.append({"output": analysis.label((block.path, "")), "input": analysis.label(origin), "through_state": stored,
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
