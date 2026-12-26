"""Change a saved design by the names in it. An edit that would make wrong hardware leaves the file as it was."""
from __future__ import annotations

from contextlib import contextmanager
from copy import deepcopy
from dataclasses import dataclass, field
import hashlib
import json
import os
from pathlib import Path
import re
import tempfile

from flow_cli.editing.formats import format_text, parse_format
from flow_cli.editing.library import block_library
from flow_cli.editing.propagation import (assumed_inputs, bound, connected, contract_of, edited, is_pinned, open_inputs_that_fit,
                                          propagate, rebuilt_ports, same_type, without_lost_ports)
from flow_compiler.design_file import DesignFileError, design_from_document
from flow_compiler.graph_utils import sanitize_identifier, subsystem_identifier
from flow_compiler.ir_schema import CANONICAL_CLOCKING, IRDiagnostic, draft_problems
from flow_compiler.port_order import has_declared_port_order, ordered_ports
from flow_compiler.signals import descriptor, port_format, upgraded_port

SIDES = ("inputPorts", "outputPorts")
OPEN = "E_INPUT_UNCONNECTED"
BLOCK_WIDTH, BLOCK_HEIGHT, GAP = 200, 120, 80


class EditError(ValueError):
    """The edit does not fit the design. ``problems`` holds diagnostics as the compiler reports them."""
    def __init__(self, message: str, problems: list[dict] = ()):
        super().__init__(message)
        self.problems = list(problems) or [{"code": "E_EDIT", "severity": "error", "message": message}]


@dataclass
class Changes:
    """What one edit did, beyond what was asked for."""
    types: list = field(default_factory=list)  # {"port", "from", "to"}
    removed_wires: list = field(default_factory=list)


# ---------------------------------------------------------------- reading a document
def _upgraded_node(node: dict) -> dict:
    data = {"params": [], **node["data"]}
    if data.get("graph"):
        data["graph"] = upgraded_graph(data["graph"])
    for side in SIDES:
        ports = [upgraded_port(port) for port in data.get(side) or []]
        if data.get("graph") and ports and not any("boundaryRef" in port for port in ports):
            inner = _boundaries(data["graph"], side)
            if len(inner) == len(ports):
                ports = [{**port, "boundaryRef": source["boundaryRef"]} for port, source in zip(ports, inner)]
        elif not data.get("graph") and not has_declared_port_order(data["id"]):
            try:
                ports = ordered_ports(ports)
            except ValueError:
                pass  # The check names the port.
        data[side] = ports
    data["params"] = data["params"] or []
    return {**node, "data": data}


def upgraded_graph(graph: dict) -> dict:
    """The graph as the editor holds it, with one signal descriptor per port."""
    return {**graph, "nodes": [_upgraded_node(node) for node in graph["nodes"]], "edges": list(graph["edges"])}


def _boundaries(graph: dict, side: str) -> list:
    """The ports that a subsystem shows outside for the port blocks inside it."""
    kind, inner = ("inPort", "outputPorts") if side == "inputPorts" else ("outPort", "inputPorts")
    return [{**port, "name": node["data"]["name"], "boundaryRef": {"nodeId": node["id"], "portId": port["id"]}}
            for node in graph["nodes"] if node["data"]["id"] == kind for port in node["data"][inner]]


def _reconciled(existing: list, graph: dict, side: str) -> list:
    """The outer ports of a changed subsystem. A port that stays keeps its ID, and so its wire."""
    def key(port):
        return port["boundaryRef"]["nodeId"], port["boundaryRef"]["portId"]
    current = {key(port): port for port in _boundaries(graph, side)}
    used, result = {port["id"] for port in existing}, []
    for old in existing:
        if old.get("boundaryRef") and key(old) in current:
            result.append({**current.pop(key(old)), "id": old["id"]})
    for port in current.values():
        base = name = "__".join(map(subsystem_identifier, key(port)))
        serial = 2
        while name in used:
            name, serial = f"{base}_{serial}", serial + 1
        used.add(name)
        result.append({**port, "id": name})
    return result


# ---------------------------------------------------------------- names
def port_label(data: dict, side: str, port: dict) -> str:
    """The shortest name of a port that an endpoint accepts."""
    if data.get("graph"):
        names = [item["name"] for item in data[side]]
        return port["name"] if names.count(port["name"]) == 1 else port["id"]
    return port["id"]


def endpoint(data: dict, side: str, port_id: str, prefix: str = "") -> str:
    port = next((port for port in data[side] if port["id"] == port_id), None)
    name = prefix + data.get("name", "")
    return name if len(data[side]) == 1 and port else f"{name}.{port_label(data, side, port) if port else port_id}"


def wires(graph: dict, prefix: str = "") -> list[tuple[str, str]]:
    """The names of both ends of every edge, in the same order. A block that does not exist shows as its ID."""
    blocks = {node["id"]: node["data"] for node in graph["nodes"]}

    def end(node_id, side, port_id):
        return endpoint(blocks[node_id], side, port_id, prefix) if node_id in blocks else f"{prefix}{node_id}.{port_id}"
    return [(end(edge["source"], "outputPorts", edge["sourceHandle"]), end(edge["target"], "inputPorts", edge["targetHandle"]))
            for edge in graph["edges"]]


def _find_port(data: dict, side: str, name: str | None, label: str) -> dict:
    ports = data[side]
    word = "output" if side == "outputPorts" else "input"
    known = ", ".join(port_label(data, side, port) for port in ports)
    if name is None:
        if len(ports) == 1:
            return ports[0]
        raise EditError(f"'{label}' has no {word}s" if not ports else
                        f"'{label}' has several {word}s. Choose one, for example {label}.{port_label(data, side, ports[0])}. "
                        f"It has {known}")
    # First the name that flow show prints. A renamed port of a subsystem can still have the old name of another as its ID.
    for matches in (lambda port: port_label(data, side, port) == name, lambda port: name in (port["id"], port.get("name"))):
        found = [port for port in ports if matches(port)]
        if len(found) == 1:
            return found[0]
        if found:
            raise EditError(f"'{label}' has {len(found)} {word}s that '{name}' can mean. Rename one of them in the design")
    raise EditError(f"'{label}' has no {word} '{name}'. It has {known or f'no {word}s'}")


class Project:
    def __init__(self, document: dict, content: bytes = b"", path: Path | None = None):
        self.path, self.content = path, content
        design_from_document(document)  # Refuses what is not a Flow document.
        try:
            graph = upgraded_graph(document["graph"])
        except (ValueError, KeyError, TypeError, AttributeError, RecursionError) as error:
            raise DesignFileError(f"The design has an invalid block or port: {error}") from error
        kind = document.get("format") or ("flow-project" if {"tests", "simState"} & document.keys() else "flow-ir")
        self.document = {**document, "format": kind, "formatVersion": 2, "graph": graph}

    @classmethod
    def read(cls, path: Path) -> Project:
        content = path.read_bytes()
        try:
            document = json.loads(content)
        except (ValueError, RecursionError) as error:
            raise DesignFileError(f"{path}: Not a JSON document: {error}") from error
        if not isinstance(document, dict):
            raise DesignFileError(f"{path}: A Flow document must be a JSON object")
        try:
            return cls(document, content, path)
        except DesignFileError as error:
            raise DesignFileError(f"{path}: {error}") from error

    def save(self) -> None:
        """Replace the file in one step, unless something else changed it since it was read."""
        text = self.content.decode("utf-8")
        indent = re.match(r"\s*\{\r?\n( +|\t+)", text)
        layout = {"indent": len(indent[1]) if indent and indent[1][0] == " " else indent[1]} if indent else \
            {"indent": 2} if not text else {"separators": (",", ":")}
        content = json.dumps(self.document, ensure_ascii=False, **layout) + ("\n" if text.endswith("\n") or not text else "")
        target = self.path.resolve()
        handle, temporary = tempfile.mkstemp(prefix=f".{target.name}.", dir=target.parent)
        try:
            with os.fdopen(handle, "wb") as file:
                file.write(content.encode("utf-8", "surrogatepass"))
                file.flush()
                os.fsync(file.fileno())
            os.chmod(temporary, target.stat().st_mode & 0o777)
            if target.read_bytes() != self.content:
                raise EditError(f"{self.path} changed during this edit. Run the command again")
            os.replace(temporary, target)
        except BaseException:
            Path(temporary).unlink(missing_ok=True)
            raise
        self.content = content.encode("utf-8", "surrogatepass")

    # ------------------------------------------------------------ finding things
    @property
    def graph(self) -> dict:
        return self.document["graph"]

    def level(self, ids: tuple) -> dict:
        graph = self.graph
        for node_id in ids:
            graph = next(node["data"]["graph"] for node in graph["nodes"] if node["id"] == node_id)
        return graph

    def node(self, ids: tuple) -> dict:
        return next(node for node in self.level(ids[:-1])["nodes"] if node["id"] == ids[-1])

    def path_name(self, ids: tuple) -> str:
        graph, names = self.graph, []
        for node_id in ids:
            node = next((node for node in graph["nodes"] if node["id"] == node_id), None) if graph else None
            names.append(node["data"].get("name") or node_id if node else node_id)
            graph = node["data"].get("graph") if node else None
        return "/".join(names)

    def _matches(self, text: str) -> list[tuple]:
        """Every block that ``text`` can mean. ``@`` before a part gives the ID of a block instead of its name."""
        def search(graph, rest):
            for node in graph["nodes"]:
                for label in dict.fromkeys((node["data"].get("name") or node["id"], "@" + node["id"])):
                    if rest == label:
                        yield (node["id"],)
                    if rest.startswith(label + "/") and node["data"].get("graph"):
                        yield from ((node["id"], *inner) for inner in search(node["data"]["graph"], rest[len(label) + 1:]))
        return list(dict.fromkeys(search(self.graph, text)))

    @staticmethod
    def _id_path(ids: tuple) -> str:
        return "/".join("@" + node_id for node_id in ids)

    def _only(self, text: str, meanings: list[tuple[tuple, str | None]]) -> tuple[tuple, str | None]:
        """A name that can mean two things is refused. A guess could wire the wrong hardware."""
        if len(meanings) > 1:
            shown = [f"{self._id_path(ids)}{'.' + port if port else ''} ({'port ' + port + ' of ' if port else 'block '}{self.path_name(ids)})"
                     for ids, port in meanings]
            raise EditError(f"'{text}' can mean {' or '.join(shown)}. Write the one you want with @")
        return meanings[0]

    def find(self, text: str) -> tuple:
        """The IDs that lead to a block named like ``mixer`` or ``nco/phase``."""
        found = self._matches(text)
        if found:
            return self._only(text, [(ids, None) for ids in found])[0]
        parents = self._matches(text.rpartition("/")[0]) if "/" in text else []
        parent = parents[0] if len(parents) == 1 else None
        inside = parent and self.node(parent)["data"].get("graph")
        names = [node["data"].get("name") or node["id"] for node in (inside or self.graph)["nodes"]]
        listed = ", ".join(names[:20]) + (f" and {len(names) - 20} more" if len(names) > 20 else "")
        raise EditError(f"There is no block '{text}'. {self.path_name(parent) if inside else 'The design'} has {listed or 'no blocks'}")

    def find_endpoint(self, text: str) -> tuple[tuple, str | None]:
        """A block and the port after the last dot, or None if the text names no port."""
        block, dot, port = text.rpartition(".")
        with_port = self._matches(block) if dot else []
        meanings = [(ids, None) for ids in self._matches(text)]
        # Beside a block of that name, a port that does not exist is no second meaning.
        meanings += [(ids, port) for ids in with_port if not meanings or self._has_port(ids, port)]
        return self._only(text, meanings) if meanings else (self.find(block if dot else text), port)

    def _has_port(self, ids: tuple, name: str) -> bool:
        data = self.node(ids)["data"]
        return any(name in (port["id"], port.get("name")) for side in SIDES for port in data[side])

    def _require_editable(self, ids: tuple) -> None:
        for depth in range(1, len(ids) + 1):
            data = self.node(ids[:depth])["data"]
            if is_pinned(data):
                raise EditError(f"The inside of '{self.path_name(ids[:depth])}' cannot change, because it is linked to the library "
                                f"module {data['libraryLink']['libraryId']}. Make it an editable copy in Flow first")

    # ------------------------------------------------------------ checking
    def problems(self) -> tuple[list[IRDiagnostic], int]:
        """What the compiler would report. An open input takes the type its block will need, not its library type."""
        def drawn(graph):
            nodes = []
            for node in graph["nodes"]:
                data = node["data"]
                if data.get("graph"):
                    data = {**data, "graph": drawn(data["graph"])}
                else:
                    wired = {edge["targetHandle"] for edge in graph["edges"] if edge["target"] == node["id"]}
                    try:
                        data = {**data, "inputPorts": open_inputs_that_fit(data, wired, assumed_inputs(data, lambda port: port["id"] in wired))}
                    except (ValueError, KeyError, TypeError):
                        pass
                nodes.append({**node, "data": data})
            return {**graph, "nodes": nodes}
        return draft_problems(design_from_document({**self.document, "graph": drawn(self.graph)}))

    def describe(self, problem: IRDiagnostic) -> dict:
        """A diagnostic with names in place of IDs."""
        item = problem.as_dict()
        path = problem.node_path or ((problem.node_id,) if problem.node_id else ())
        if path:
            item["block"] = self.path_name(path)
        if problem.code == "E_EDGE_SIGNAL_MISMATCH":
            graph = self.level(path[:-1])
            edge = next(edge for edge in graph["edges"] if edge["target"] == problem.node_id
                        and edge["targetHandle"] == problem.port_id)
            blocks = {node["id"]: node["data"] for node in graph["nodes"]}
            prefix = f"{self.path_name(path[:-1])}/" if path[1:] else ""
            sides = [(blocks[edge["source"]], "outputPorts", edge["sourceHandle"]), (blocks[edge["target"]], "inputPorts", edge["targetHandle"])]
            texts = [(endpoint(data, side, port, prefix),
                      format_text(port_format(next(item for item in data[side] if item["id"] == port)))) for data, side, port in sides]
            loops = self._closes_loop(graph, edge)
            item["message"] = (f"{texts[0][0]} is {texts[0][1]}, but {texts[1][0]} is {texts[1][1]}. "
                + ("The feedback loop adds bits on every round. Put a quantize block in it" if loops and not is_pinned(sides[1][0])
                   else "Add a quantize block between them, or change the type"))
        return item

    @staticmethod
    def _closes_loop(graph: dict, edge: dict) -> bool:
        reached, waiting = set(), [edge["target"]]
        while waiting:
            name = waiting.pop()
            if name not in reached:
                reached.add(name)
                waiting += [item["target"] for item in graph["edges"] if item["source"] == name]
        return edge["source"] in reached

    def open_inputs(self) -> list[str]:
        def visit(graph, prefix):
            wired = {(edge["target"], edge["targetHandle"]) for edge in graph["edges"]}
            for node in graph["nodes"]:
                data = node["data"]
                yield from (endpoint(data, "inputPorts", port["id"], prefix) for port in data["inputPorts"]
                            if (node["id"], port["id"]) not in wired)
                if data.get("graph"):
                    yield from visit(data["graph"], f"{prefix}{data.get('name')}/")
        return list(visit(self.graph, ""))

    # ------------------------------------------------------------ changing
    def _types(self) -> dict:
        def visit(graph, ids, prefix):
            for node in graph["nodes"]:
                data = node["data"]
                # An input has the type of its wire, so it says something new only where the wire ends.
                for side in SIDES[1:] if data["outputPorts"] else SIDES[:1]:
                    for port in data[side]:
                        yield (*ids, node["id"], side, port["id"]), (endpoint(data, side, port["id"], prefix), format_text(port_format(port)))
                if data.get("graph"):
                    yield from visit(data["graph"], (*ids, node["id"]), f"{prefix}{data.get('name')}/")
        return dict(visit(self.graph, (), ""))

    def _commit(self, ids: tuple, nodes: list, edges: list, *, check: bool = True, params: list | None = None) -> Changes:
        """Put a changed level back, update everything around it, and refuse the result if it has new errors."""
        previous, before, types = self.document, self.problems(), self._types()
        old_wires = self._all_wires()
        graph = {**self.level(ids), "nodes": nodes, "edges": edges}
        for depth in range(len(ids) - 1, -1, -1):
            parent = self.level(ids[:depth])
            old = next(node["data"] for node in parent["nodes"] if node["id"] == ids[depth])
            data = {**old, "graph": graph, **{side: _reconciled(old[side], graph, side) for side in SIDES}}
            outer = [node if node["id"] != ids[depth] else {**node, "data": data} for node in parent["nodes"]]
            wires_left = without_lost_ports(ids[depth], data, parent["edges"])
            outputs = {port["id"]: port for port in old["outputPorts"]}
            if any(port["id"] not in outputs or not same_type(port, outputs[port["id"]]) for port in data["outputPorts"]):
                outer = propagate(outer, wires_left, [ids[depth]])
            graph = {**parent, "nodes": outer, "edges": wires_left}
        document = {**previous, "graph": graph}
        if params is not None:
            document["params"] = params
        nodes, edges = bound(graph["nodes"], graph["edges"], document.get("params") or [])
        self.document = {**document, "graph": {**graph, "nodes": nodes, "edges": edges}}
        if check:
            try:
                self._refuse_new(before)
            except EditError:
                self.document = previous
                raise
        kept = set(self._all_wires())
        return Changes([{"port": name, "from": types[key][1], "to": text} for key, (name, text) in self._types().items()
                        if key in types and types[key][1] != text],
                       [wire for key, wire in old_wires.items() if key not in kept])

    def _all_wires(self) -> dict:
        def visit(graph, ids, prefix):
            for edge, wire in zip(graph["edges"], wires(graph, prefix)):
                yield (*ids, edge["source"], edge["sourceHandle"], edge["target"], edge["targetHandle"]), wire
            for node in graph["nodes"]:
                if node["data"].get("graph"):
                    yield from visit(node["data"]["graph"], (*ids, node["id"]), f"{prefix}{node['data'].get('name')}/")
        return dict(visit(self.graph, (), ""))

    def _refuse_new(self, before: tuple[list, int]) -> None:
        def key(item):
            return item.code, item.node_path or (item.node_id,), item.port_id
        old, stages = before
        now, reached = self.problems()
        known = {key(item) for item in old}
        # An edit that repairs an early error can uncover others. They were there before.
        new = [item for item in now if key(item) not in known and item.code != OPEN] if reached <= stages else []
        if new:
            described = {(item.code, item.message): self.describe(item) for item in new}
            problems = list(described.values())
            raise EditError(" ".join(dict.fromkeys(item["message"].rstrip(".") + "." for item in problems[:3])), problems)

    def add(self, kind: str, name: str | None = None, values: dict | None = None, type_text: str | None = None,
            near: str | None = None) -> tuple[str, Changes]:
        """Add a block, not wired yet. ``name`` may lead into a subsystem, as in ``filter/scale``."""
        library = block_library()["blocks"]
        if kind not in library:
            close = [item for item in library if item.lower() == kind.lower()]
            raise EditError(f"There is no block '{kind}'. " + (f"Did you mean {close[0]}?" if close else "Run flow blocks to list them"))
        data = deepcopy(library[kind]["template"])
        parent, own = (), name
        if name is not None and "/" in name:
            outer, _, own = name.rpartition("/")
            parent = self.find(outer)
            if not self.node(parent)["data"].get("graph"):
                raise EditError(f"'{outer}' is not a subsystem, so it cannot hold a block")
            self._require_editable(parent)
        graph = self.level(parent)
        if own is None:
            base = own = sanitize_identifier(data["name"]).lower()
            serial = 1
            while self._name_error(graph, own):
                own, serial = f"{base}_{serial}", serial + 1
        elif error := self._name_error(graph, own):
            raise EditError(error)
        data["name"] = own
        params = self._with_values(data, values, own) if values else None
        used = {node["id"] for node in graph["nodes"]}
        base = node_id = sanitize_identifier(own)
        serial = 2
        while node_id in used:
            node_id, serial = f"{base}_{serial}", serial + 1
        if near is not None:
            ids = self.find(near)
            if ids[:-1] != parent:
                raise EditError(f"'{near}' is not in the same graph as the new block")
            anchor = self.node(ids)
        else:
            anchor = None
        node = {"id": node_id, "type": data.pop("type", "defaultNode"), "position": _free_position(graph["nodes"], kind, anchor), "data": data}
        data["type"] = node["type"]
        nodes = [*graph["nodes"], node]
        if params is not None:
            nodes = edited(nodes, graph["edges"], node_id, {"params": params, **rebuilt_ports(data, params)})
        if type_text is not None:
            nodes = self._with_type(nodes, graph["edges"], node_id, None, type_text, own)
        changes = self._commit(parent, nodes, graph["edges"])
        return self.path_name((*parent, node_id)), changes

    @staticmethod
    def _name_error(graph: dict, name: str, node_id: str | None = None) -> str | None:
        if not name.strip():
            return "A block needs a name"
        if "/" in name:
            return "A block name cannot contain '/', which leads into a subsystem"
        if "." in name or name.startswith("@"):
            return "A block name cannot contain '.', which leads to a port, or start with '@', which gives an ID"
        key = sanitize_identifier(name)
        for node in graph["nodes"]:
            other = node["data"].get("name") or node["id"]
            if node["id"] != node_id and sanitize_identifier(other) == key:
                return f"The name '{name}' is already used" + ("" if other == name else f": in HDL it is the same as '{other}'")
        return None

    def _wire(self, source: str, target: str) -> tuple[tuple, dict]:
        ends = []
        for text, side in ((source, "outputPorts"), (target, "inputPorts")):
            ids, port = self.find_endpoint(text)
            ends.append((ids, _find_port(self.node(ids)["data"], side, port, self.path_name(ids))["id"]))
        (from_ids, output), (to_ids, input_) = ends
        if from_ids[:-1] != to_ids[:-1]:
            raise EditError(f"'{source}' and '{target}' are in different graphs. A wire crosses a subsystem through its ports")
        return from_ids[:-1], {"source": from_ids[-1], "sourceHandle": output, "target": to_ids[-1], "targetHandle": input_}

    def connect(self, source: str, target: str) -> tuple[tuple[str, str], Changes]:
        level, wire = self._wire(source, target)
        self._require_editable(level)
        graph = self.level(level)
        prefix = f"{self.path_name(level)}/" if level else ""
        name = wires({**graph, "edges": [wire]}, prefix)[0]
        for edge in graph["edges"]:
            if (edge["target"], edge["targetHandle"]) == (wire["target"], wire["targetHandle"]):
                driver = wires({**graph, "edges": [edge]}, prefix)[0][0]
                raise EditError(f"{name[1]} is already driven by {driver}" + ("" if driver == name[0] else
                                f". Run flow disconnect with {driver} and {name[1]} first"))
        used = {edge.get("id") for edge in graph["edges"]}
        base = edge_id = "{source}_{sourceHandle}__{target}_{targetHandle}".format(**wire)
        serial = 2
        while edge_id in used:
            edge_id, serial = f"{base}_{serial}", serial + 1
        labels = [edge["data"]["wireName"] for edge in graph["edges"] if (edge.get("data") or {}).get("wireName")
                  and (edge["source"], edge["sourceHandle"]) == (wire["source"], wire["sourceHandle"])]
        wire = {"id": edge_id, "type": "default", **wire, "data": {"wireName": labels[0]} if labels else {}}
        nodes = connected(graph["nodes"], graph["edges"], wire)
        return name, self._commit(level, nodes, [*graph["edges"], wire])

    def disconnect(self, source: str, target: str) -> tuple[str, str]:
        level, wire = self._wire(source, target)
        self._require_editable(level)
        graph = self.level(level)
        name = wires({**graph, "edges": [wire]}, f"{self.path_name(level)}/" if level else "")[0]
        left = [edge for edge in graph["edges"] if any(edge.get(key) != value for key, value in wire.items())]
        if len(left) == len(graph["edges"]):
            raise EditError(f"There is no wire from {name[0]} to {name[1]}")
        self._commit(level, graph["nodes"], left, check=False)
        return name

    def remove(self, text: str) -> tuple[str, Changes]:
        ids = self.find(text)
        self._require_editable(ids[:-1])
        graph, name = self.level(ids[:-1]), self.path_name(ids)
        return name, self._commit(ids[:-1], [node for node in graph["nodes"] if node["id"] != ids[-1]],
            [edge for edge in graph["edges"] if ids[-1] not in (edge["source"], edge["target"])], check=False)

    def set(self, text: str, values: dict, type_text: str | None = None, name: str | None = None) -> tuple[str, Changes]:
        """Change parameters, the output type and the name of a block together. ``.`` is the design itself."""
        if text == ".":
            if type_text is not None or name is not None:
                raise EditError("The design itself has parameters only")
            params = self._with_values({"id": "module", "graph": self.graph, "params": self.document.get("params") or []},
                                       values, "the design")
            return ".", self._commit((), self.graph["nodes"], self.graph["edges"], params=params)
        ids, port = self.find_endpoint(text)
        if port is not None and type_text is None:
            raise EditError(f"'{text}' is a port. Only --type applies to a port")
        level = ids[:-1]
        self._require_editable(level)
        graph, node_id, label = self.level(level), ids[-1], self.path_name(ids)
        nodes, edges = graph["nodes"], graph["edges"]
        if name is not None:
            if error := self._name_error(graph, name, node_id):
                raise EditError(error)
            nodes = [{**node, "data": {**node["data"], "name": name}} if node["id"] == node_id else node for node in nodes]
        if values:
            data = next(node["data"] for node in nodes if node["id"] == node_id)
            params = self._with_values(data, values, label)
            nodes = edited(nodes, edges, node_id, {"params": params, **rebuilt_ports(data, params)})
            edges = without_lost_ports(node_id, next(node["data"] for node in nodes if node["id"] == node_id), edges)
        if type_text is not None:
            nodes = self._with_type(nodes, edges, node_id, port, type_text, label)
        changes = self._commit(level, nodes, edges)
        return self.path_name(ids), changes

    @staticmethod
    def _with_type(nodes: list, edges: list, node_id: str, port_name: str | None, text: str, label: str) -> list:
        data = next(node["data"] for node in nodes if node["id"] == node_id)
        if data.get("graph"):
            raise EditError(f"'{label}' is a subsystem. Its port types follow the blocks inside it")
        if not data["outputPorts"]:
            raise EditError(f"'{label}' has no output. Its input takes the type of the wire")
        name = port_name or data["outputPorts"][0]["id"]
        port = _find_port(data, "outputPorts", name, label)
        ports = [{**item, "signal": descriptor(parse_format(text))} if item is port else item for item in data["outputPorts"]]
        return edited(nodes, edges, node_id, {"outputPorts": ports})

    @staticmethod
    def _with_values(data: dict, values: dict, label: str) -> list:
        specs = {} if data.get("graph") else contract_of(data)["parameters"]
        params = {item["id"]: item for item in data["params"]}
        template = {} if data.get("graph") else {item["id"]: item for item in
                                                 block_library()["blocks"][data["id"]]["template"]["params"]}
        known = [*dict.fromkeys([*params, *specs])]
        for name, text in values.items():
            if name not in known:
                raise EditError(f"{label} has no parameter '{name}'. " + (f"It has {', '.join(known)}" if known else "It has none"))
            item = params.get(name) or template.get(name) or {"id": name, "name": name}
            if "parameter" in item:
                raise EditError(f"'{name}' of {label} takes its value from the parameter '{item['parameter']}' of the subsystem around it. "
                                "Set it there")
            # Without a contract, a whole number says nothing about the values that may follow.
            spec = specs.get(name) or {"type": {bool: "boolean", int: "number", float: "number"}.get(type(item.get("value")), "string")}
            params[name] = {**item, "value": _value(spec, text, name)}
        return list(params.values())


def _value(spec: dict, text: str, name: str):
    try:
        if spec["type"] == "boolean":
            return {"true": True, "false": False}[text.lower()]
        if spec["type"] == "integer":
            return int(text, 0)
        if spec["type"] == "number":
            return int(text) if re.fullmatch(r"[+-]?\d+", text) else float(text)
        if spec["type"] == "enum":
            return next(value for value in spec["allowed"] if str(value) == text)
    except (KeyError, ValueError, StopIteration):
        wanted = {"boolean": "true or false", "integer": "an integer", "number": "a number",
                  "enum": "one of " + ", ".join(map(str, spec.get("allowed", [])))}[spec["type"]]
        raise EditError(f"'{name}' must be {wanted}, not '{text}'") from None
    return text


def _free_position(nodes: list, kind: str, anchor: dict | None) -> dict:
    """A place where the new block covers nothing. Blocks that are there do not move."""
    places = [(node.get("position", {}).get("x", 0), node.get("position", {}).get("y", 0)) for node in nodes]
    if not places:
        return {"x": 0, "y": 0}
    if anchor is not None:
        x, y = anchor.get("position", {}).get("x", 0) + BLOCK_WIDTH + GAP, anchor.get("position", {}).get("y", 0)
    elif kind == "inPort":
        x, y = min(places)[0], max(place[1] for place in places) + BLOCK_HEIGHT
    else:
        x, y = max(places)[0] + BLOCK_WIDTH + GAP, max(places)[1]
    while any(abs(x - left) < BLOCK_WIDTH and abs(y - top) < BLOCK_HEIGHT for left, top in places):
        y += BLOCK_HEIGHT
    return {"x": round(x / 10) * 10, "y": round(y / 10) * 10}


def saved_tests(document: dict) -> list[dict]:
    """The tests of a design. One that cannot run has a ``problem`` in place of its script."""
    entries = document.get("tests") or []
    if not isinstance(entries, list):
        return [{"id": "tests", "name": "tests", "script": "", "problem": "The tests of this design are not a list"}]
    result = []
    for number, entry in enumerate(entries, 1):
        entry = entry if isinstance(entry, dict) else {}
        name, script = entry.get("name"), entry.get("script")
        usable = isinstance(name, str) and name.strip()
        item = {"name": name if usable else f"test {number}", "script": script if isinstance(script, str) else ""}
        item["id"] = entry["id"] if isinstance(entry.get("id"), str) and entry["id"] else item["name"]
        if not usable or not isinstance(script, str):
            missing = " and ".join(word for word, there in (("name", usable), ("script", isinstance(script, str))) if not there)
            item["problem"] = f"Test {number} of the design has no valid {missing}"
        result.append(item)
    return result


def new_project(name: str) -> dict:
    """An empty design, as the editor saves one."""
    return {"format": "flow-project", "formatVersion": 2, "id": "module", "name": name, "description": "", "icon": "\\mapsto",
            "combinatorial": False, "parallelization": 1, "graph": {"nodes": [], "edges": []}, "hdl": "", "params": [],
            "clocking": CANONICAL_CLOCKING, "tests": [], "simState": {"vectorInputs": {}, "selectedProbeIds": []}}


@contextmanager
def locked(path: Path):
    """Let one command at a time edit a file, so that commands started together do not lose each other's change."""
    user = os.getuid() if hasattr(os, "getuid") else ""
    name = hashlib.sha256(f"{user} {path.resolve()}".encode("utf-8", "surrogatepass")).hexdigest()[:32]
    with open(Path(tempfile.gettempdir()) / f"flow-edit-{name}.lock", "a+b") as file:
        if os.name == "nt":
            import msvcrt
            import time
            while True:
                try:
                    file.seek(0)
                    msvcrt.locking(file.fileno(), msvcrt.LK_NBLCK, 1)
                    break
                except OSError:
                    time.sleep(0.05)
            try:
                yield
            finally:
                file.seek(0)
                msvcrt.locking(file.fileno(), msvcrt.LK_UNLCK, 1)
        else:
            import fcntl
            fcntl.flock(file, fcntl.LOCK_EX)
            yield
