"""flow blocks and flow show."""
import json
from pathlib import Path
import sys

from flow_cli.editing.formats import format_text
from flow_cli.editing.library import block_library
from flow_cli.editing.project import EditError, Project, port_label, saved_tests, wires
from flow_cli.editing.propagation import block_kind, is_pinned
from flow_compiler.block_contracts import get_block_contract_catalog, resolved_block_latency
from flow_compiler.signals import port_format

LONGEST_VALUE = 60


def _table(rows: list[list[str]]) -> list[str]:
    widths = [max(len(row[i]) for row in rows) for i in range(len(rows[0]))] if rows else []
    return ["  " + "  ".join(cell.ljust(width) for cell, width in zip(row, widths)).rstrip() for row in rows]


# ---------------------------------------------------------------- flow blocks
def _block(kind: str) -> dict:
    contract, entry = get_block_contract_catalog()["blocks"][kind], block_library()["blocks"][kind]
    template, text = entry["template"], entry["help"]
    described = {port["name"]: port["description"] for port in text["ports"]}
    shown = {item["id"]: item for item in template["params"]}
    parameters = [{"name": name, **{key: spec[key] for key in ("type", "minimum", "maximum", "allowed") if key in spec},
                   "default": shown.get(name, {}).get("value", spec.get("default")),
                   "description": shown.get(name, {}).get("description", "")}
                  for name, spec in contract["parameters"].items() if name in shown]
    latency = contract["timing"]["latency"]
    controls = contract["interface"]["controlInputs"]
    return {
        "kind": kind, "title": contract["displayName"], "summary": contract.get("summary") or template["description"],
        "category": contract["category"], "status": contract["status"], "inLibrary": entry["inLibrary"],
        "latency": latency.get("value", latency.get("parameter", latency["kind"])),
        "inputs": [{"name": port["id"], "type": format_text(port_format(port)),
                    "description": described.get(port["id"]) or port.get("description", "")} for port in template["inputPorts"]],
        "optionalInputs": [{"name": name, "presentWhen": spec["presentWhen"]} for name, spec in controls.items() if spec["presentWhen"]],
        "outputs": [{"name": port["id"], "type": format_text(port_format(port)),
                     "description": described.get(port["id"]) or port.get("description", "")} for port in template["outputPorts"]],
        "parameters": parameters, "description": text["description"], "algorithm": text["algorithm"],
        "dataTypes": text["dataTypes"], "notes": text["notes"],
    }


def _limits(item: dict) -> str:
    if "allowed" in item:
        return " | ".join(map(str, item["allowed"]))
    if "minimum" in item or "maximum" in item:
        return f"{item['type']}, {item.get('minimum', '')} to {item.get('maximum', '')}"
    return item["type"]


def _blocks(args) -> int:
    library = block_library()["blocks"]
    if args.kind is None:
        found = [_block(kind) for kind, entry in library.items() if entry["inLibrary"]]
        if args.json:
            print(json.dumps({"blocks": [{key: item[key] for key in ("kind", "title", "summary", "category")} for item in found]}, indent=2))
            return 0
        for category in dict.fromkeys(item["category"] for item in found):
            print(category.capitalize())
            print("\n".join(_table([[item["kind"], item["summary"]] for item in found if item["category"] == category])))
        print("\nRun flow blocks KIND for the ports and parameters of one block.")
        return 0
    if args.kind not in library:
        close = [kind for kind in library if args.kind.lower() in (kind.lower(), library[kind]["help"]["title"].lower())]
        raise ValueError(f"There is no block '{args.kind}'. " + (f"Did you mean {close[0]}?" if close else "Run flow blocks to list them"))
    item = _block(args.kind)
    if args.json:
        print(json.dumps(item, indent=2, ensure_ascii=False))
        return 0
    print(f"{item['kind']}: {item['summary']}")
    if not item["inLibrary"]:
        print("Older designs use this block. The library offers another one for new designs.")
    if item["status"] == "experimental":
        print("This block has no hardware yet, so a design cannot use it.")
    print(f"\n{item['description']}")
    for title, ports in (("Inputs", item["inputs"]), ("Outputs", item["outputs"])):
        optional = item["optionalInputs"] if title == "Inputs" else []
        if ports or optional:
            print(f"\n{title} (types when new. Data types follow the wires)" if title == "Inputs" else f"\n{title}")
            print("\n".join(_table([[port["name"], port["type"], port["description"]] for port in ports])))
        for port in optional:
            print(f"  {port['name']} appears with {port['presentWhen']}=true")
    if item["parameters"]:
        print("\nParameters")
        print("\n".join(_table([[f"{p['name']}={_text(p['default'])}", _limits(p), p["description"]] for p in item["parameters"]])))
    latency = item["latency"]
    print(f"\nLatency: {latency}" + ((" clock" if latency == 1 else " clocks") if type(latency) is int else ""))
    for heading, text in (("Result", item["algorithm"]), ("Data types", item["dataTypes"])):
        if text:
            print(f"\n{heading}: {text}")
    for note in item["notes"]:
        print(f"\nNote: {note if isinstance(note, str) else json.dumps(note, ensure_ascii=False)}")
    return 0


# ---------------------------------------------------------------- flow show
def _text(value) -> str:
    if isinstance(value, bool):
        return str(value).lower()
    text = str(value).replace("\n", "\\n")
    return text if len(text) <= LONGEST_VALUE else f"{text[:LONGEST_VALUE - 1]}…"


def _parameters(data: dict) -> dict:
    return {item["id"]: item.get("value") for item in data.get("params") or []}


def _entry(node: dict, graph: dict, prefix: str) -> dict:
    """One block with where its inputs come from and where its outputs go."""
    data = node["data"]
    names = dict(zip(map(id, graph["edges"]), wires(graph, prefix)))
    entry = {"name": data.get("name") or node["id"], "path": f"{prefix}{data.get('name') or node['id']}", "kind": block_kind(data),
             "parameters": _parameters(data)}
    bindings = {item["id"]: item["parameter"] for item in data.get("params") or [] if item.get("parameter")}
    if bindings:
        entry["parametersFrom"] = bindings
    entry["inputs"] = [{"port": port_label(data, "inputPorts", port), "type": format_text(port_format(port)),
                        "from": next((names[id(edge)][0] for edge in graph["edges"]
                                      if (edge["target"], edge["targetHandle"]) == (node["id"], port["id"])), None)}
                       for port in data["inputPorts"]]
    entry["outputs"] = [{"port": port_label(data, "outputPorts", port), "type": format_text(port_format(port)),
                         "to": [names[id(edge)][1] for edge in graph["edges"]
                                if (edge["source"], edge["sourceHandle"]) == (node["id"], port["id"])]}
                        for port in data["outputPorts"]]
    if data.get("graph"):
        entry["blocks"] = len(data["graph"]["nodes"])
        if data.get("libraryLink"):
            entry["library"] = {"id": data["libraryLink"]["libraryId"], "linked": is_pinned(data)}
    else:
        entry["latency"] = resolved_block_latency(data)
    return entry


def _entries(graph: dict, prefix: str, everything: bool) -> list[dict]:
    result = []
    for node in graph["nodes"]:
        result.append(_entry(node, graph, prefix))
        if everything and node["data"].get("graph"):
            result += _entries(node["data"]["graph"], f"{result[-1]['path']}/", True)
    return result


def _described(entry: dict) -> str:
    if "blocks" in entry:
        library = entry.get("library")
        count = f"{entry['blocks']} block{'s' if entry['blocks'] != 1 else ''}"
        parts = [f"{count}, linked to {library['id']}" if library and library["linked"] else count]
    else:
        parts = []
    sources = entry.get("parametersFrom", {})
    parts += [f"{name}={sources[name]} ({_text(value)})" if name in sources else f"{name}={_text(value)}"
              for name, value in entry["parameters"].items()]
    return " ".join(parts)


def _types(ports: list[dict]) -> str:
    return ports[0]["type"] if len(ports) == 1 else ", ".join(f"{port['port']} {port['type']}" for port in ports)


def _print_graph(entries: list[dict], pairs: list) -> None:
    print("\nBlocks")
    print("\n".join(_table([[entry["path"], entry["kind"], _types(entry["outputs"] or entry["inputs"]), _described(entry)]
                            for entry in entries])) or "  none")
    print("\nWires")
    print("\n".join(f"  {source} -> {target}" for source, target in pairs) or "  none")


def _all_wires(graph: dict, prefix: str, everything: bool) -> list:
    pairs = wires(graph, prefix)
    for node in graph["nodes"] if everything else ():
        if node["data"].get("graph"):
            pairs += _all_wires(node["data"]["graph"], f"{prefix}{node['data'].get('name')}/", True)
    return pairs


def _show(args) -> int:
    project = Project.read(Path(args.design))
    tests = saved_tests(project.document)
    if args.test is not None:
        test = next((item for item in tests if args.test in (item["name"], item["id"])), None)
        if test is None:
            raise ValueError(f"There is no test '{args.test}'. The design has {', '.join(item['name'] for item in tests) or 'no tests'}")
        if "problem" in test:
            raise ValueError(test["problem"])
        print(json.dumps({"name": test["name"], "script": test["script"]}, indent=2) if args.json else test["script"].rstrip("\n"))
        return 0
    entry, graph, prefix = None, project.graph, ""
    if args.block is not None:
        try:
            ids = project.find(args.block)
        except EditError as error:
            raise ValueError(str(error)) from None
        around = project.path_name(ids[:-1])
        node = project.node(ids)
        entry = _entry(node, project.level(ids[:-1]), f"{around}/" if around else "")
        graph, prefix = node["data"].get("graph"), f"{entry['path']}/"
    entries = _entries(graph, prefix, args.all) if graph else []
    pairs = _all_wires(graph, prefix, args.all) if graph else []
    problems = [project.describe(item) for item in project.problems()[0]] if entry is None else []
    if args.json:
        inside = {"blocks": entries, "wires": [{"from": source, "to": target} for source, target in pairs]} if graph else {}
        head = {**entry, "blockCount": entry.pop("blocks", None)} if entry else {
            "name": project.document.get("name"), "description": project.document.get("description", ""),
            "parameters": _parameters(project.document), "tests": [item["name"] for item in tests],
            "openInputs": project.open_inputs(), "diagnostics": problems}
        if head.get("blockCount", 0) is None:
            del head["blockCount"]
        print(json.dumps({**head, **inside}, indent=2, ensure_ascii=False))
        return 0
    if entry is None:
        about = project.document.get("description")
        print(f"{project.document.get('name')}" + (f": {about}" if about else ""))
        for name, value in _parameters(project.document).items():
            print(f"  parameter {name}={_text(value)}")
    else:
        print(f"{entry['path']}: {entry['kind']} {_described(entry)}".rstrip())
        rows = [["in", port["port"], port["type"], f"from {port['from']}" if port["from"] else "open"] for port in entry["inputs"]]
        rows += [["out", port["port"], port["type"], f"to {', '.join(port['to'])}" if port["to"] else "not used"] for port in entry["outputs"]]
        print("\n".join(_table(rows)))
    if graph:
        _print_graph(entries, pairs)
    if entry is None:
        print("\nTests")
        print("\n".join(f"  {item['name']}" + (f"  {item['problem']}" if "problem" in item else "") for item in tests) or "  none")
        for item in problems:
            print(f"{item['severity']}: {item['code']}{' at ' + item['block'] if 'block' in item else ''}: {item['message']}", file=sys.stderr)
    return 0


def add_commands(commands) -> None:
    blocks = commands.add_parser("blocks", help="List the blocks, or explain one.", description="List the blocks, or explain one.")
    blocks.add_argument("kind", nargs="?", help="kind of block, such as muxN")
    blocks.add_argument("--json", action="store_true", help="print as JSON")
    blocks.set_defaults(run=_blocks)
    text = "Summarize a design, a subsystem or a block."
    show = commands.add_parser("show", help=text, description=text)
    show.add_argument("design", help="a .flow project")
    show.add_argument("block", nargs="?", help="a block such as mixer, or nco/phase for one in a subsystem")
    show.add_argument("--all", action="store_true", help="also list what is inside every subsystem")
    show.add_argument("--test", metavar="NAME", help="print the Python of one test")
    show.add_argument("--json", action="store_true", help="print as JSON")
    show.set_defaults(run=_show)
