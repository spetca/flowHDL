"""Recover block provenance from the final, partitioned Amaranth/Yosys export."""
import json
import re

from .graph_utils import (expand_port, get_preferred_label, inport_signal_name,
                          physical_output_signal_name, readable_port_names,
                          sanitize_identifier, subsystem_identifier)


def python_origins(source):
    origins = {}
    path = ()
    for number, line in enumerate(source.splitlines(), 1):
        if line.startswith("        # flow-origin "):
            path = tuple(json.loads(line.split("flow-origin ", 1)[1]))
        elif path and line.startswith("        ") and not line.lstrip().startswith("#"):
            origins[number] = path
    return origins


def signal_paths(graph, parent):
    """Resolve declared output aliases using the same allocation as the generator."""
    nodes, edges = graph["nodes"], graph["edges"]
    readable = readable_port_names(nodes, edges)
    names = {}
    for node in nodes:
        data = node["data"]
        if isinstance(data.get("graph"), dict):
            continue
        output = data["id"] == "outPort"
        for port in data.get("inputPorts" if output else "outputPorts", []):
            for physical in expand_port(port):
                handle = physical["handleId"]
                if output:
                    name = sanitize_identifier(data.get("name", node["id"])) + handle[len(port["id"]):]
                elif data["id"] == "inPort":
                    name = inport_signal_name(node, port, handle, edges)
                elif get_preferred_label(node["id"], port["id"], edges):
                    name = physical_output_signal_name(node["id"], port, handle, edges)
                else:
                    name = readable[node["id"], "output", handle]
                names[name] = (parent + (node["id"],), port["id"], data["id"])
    return names


def instance_paths(module):
    result = {}
    scopes = {}

    def visit(graph, scope, parent):
        scopes[scope.rstrip(".")] = signal_paths(graph, parent)
        for node in graph["nodes"]:
            data = node["data"]
            path = parent + (node["id"],)
            if isinstance(data.get("graph"), dict):
                key = scope + subsystem_identifier(node["id"])
                visit(data["graph"], key + ".", path)
            elif data["id"] in {"rom", "ram", "simpleDualRAM", "dualRAM", "trueDualRAM"}:
                key = scope + "_" + data["id"] + "_" + sanitize_identifier(node["id"])
            else:
                continue
            result[key] = path

    visit(module["graph"], "", ())
    return result, scopes


# Match the syntax emitted by write_verilog. Never match substrings of signal names.
ATTRIBUTE = re.compile(r'\(\*.*?\*\)')
DECL = re.compile(r'^\s*(?:wire|reg|input|output)\s+(?:signed\s+)?(?:\[[^]]+\]\s+)?([^\s;]+)\s*;')
ASSIGN = re.compile(r'^\s*assign\s+([^\s=]+)\s*=')


def trace_file(block, origins, temp_file, source_name, instance, signals):
    """Use only the current conversion's source locations. Keep ambiguous origins."""
    locations = re.compile(re.escape(temp_file) + r':(\d+)')
    declarations = {}
    entries = []
    pending = set()
    for number, line in enumerate(block.splitlines(), 1):
        for attr in ATTRIBUTE.findall(line):
            for location in locations.findall(attr):
                if int(location) in origins:
                    pending.add(origins[int(location)])
        body = ATTRIBUTE.sub("", line).strip()
        if not body:
            continue
        paths, pending = pending, set()
        kind = "source"
        if body.startswith("module ") and instance:
            paths = {instance}
            kind = "instance"
        decl = DECL.match(body)
        if decl and decl[1] in signals:
            owner, port, block_id = signals[decl[1]]
            # A child interface may be renamed to a parent net by Yosys.
            # Only bind child ports if their compiler origin agrees.
            if len(owner) == 1 or owner in paths or block_id not in ("inPort", "outPort"):
                paths = {owner}
                kind = "declaration"
        if decl and paths:
            declarations.setdefault(decl[1], set()).update(paths)
        assignment = ASSIGN.match(body)
        if assignment and not paths:
            paths = declarations.get(assignment[1], set())
            kind = "alias"
        for path in sorted(paths):
            entry = {"line": number, "path": list(path), "kind": kind}
            if kind == "declaration":
                entry.update(port=port, signal=decl[1])
            entries.append(entry)
    return block.replace(temp_file + ":", source_name + ":"), entries
