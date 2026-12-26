"""flow new, add, connect, disconnect, set and remove."""
import json
from pathlib import Path
import sys

from flow_cli.editing.formats import EXAMPLES
from flow_cli.editing.project import Changes, EditError, Project, locked, new_project

SHOWN = 20


def _values(items: list[str]) -> dict:
    values = {}
    for item in items:
        name, equals, value = item.partition("=")
        if not equals:
            raise EditError(f"Write a parameter as name=value, not '{item}'")
        if name in values:
            raise EditError(f"'{name}' has two values")
        values[name] = value
    return values


def _edit(args, change) -> int:
    """Run ``change`` on the design and save it. An error leaves the file alone."""
    path = Path(args.design)
    if not path.is_file():
        raise FileNotFoundError(f"There is no file {path}. Create a design with flow new {path}")
    try:
        with locked(path):
            project = Project.read(path)
            done, changes = change(project)
            project.save()
    except EditError as error:
        return _failed(args, error)
    remaining = [project.describe(item) for item in project.problems()[0] if item.code != "E_INPUT_UNCONNECTED"]
    opened = project.open_inputs()
    if args.json:
        print(json.dumps({"success": True, "done": done, "changedTypes": changes.types,
            "removedWires": [list(wire) for wire in changes.removed_wires], "openInputs": opened, "diagnostics": remaining}, indent=2))
        return 0
    print(done)
    lines = [f"  {item['port']} is now {item['to']} (was {item['from']})" for item in changes.types]
    lines += [f"  removed the wire {source} -> {target}" for source, target in changes.removed_wires]
    for line in lines[:SHOWN]:
        print(line)
    if len(lines) > SHOWN:
        print(f"  and {len(lines) - SHOWN} more changes")
    if opened:
        print(f"Open inputs: {', '.join(opened[:SHOWN])}" + (f" and {len(opened) - SHOWN} more" if len(opened) > SHOWN else ""))
    for item in remaining[:SHOWN]:
        print(f"still {item['severity']}: {item['code']}{' at ' + item['block'] if 'block' in item else ''}: {item['message']}", file=sys.stderr)
    return 0


def _failed(args, error: EditError) -> int:
    if args.json:
        print(json.dumps({"success": False, "diagnostics": error.problems}, indent=2))
    else:
        print(f"error: {error}\nThe design was not changed", file=sys.stderr)
    return 1


def _new(args) -> int:
    path = Path(args.design)
    if path.suffix.lower() != ".flow":
        raise ValueError("The name of a design ends in .flow")
    with path.open("x", encoding="utf-8") as file:  # Never replaces a file.
        file.write(json.dumps(new_project(args.name or path.stem), indent=2, ensure_ascii=False) + "\n")
    print(json.dumps({"success": True, "done": f"created {path}"}, indent=2) if args.json else f"created {path}")
    return 0


def _add(args) -> int:
    def change(project):
        # The name is optional, so a parameter can stand in its place.
        named = args.name is not None and "=" not in args.name
        values = _values(args.values if named or args.name is None else [args.name, *args.values])
        name, changes = project.add(args.kind, args.name if named else None, values, args.type, args.near)
        return f"added {args.kind} {name}", changes
    return _edit(args, change)


def _connect(args) -> int:
    def change(project):
        (source, target), changes = project.connect(args.source, args.target)
        return f"connected {source} -> {target}", changes
    return _edit(args, change)


def _disconnect(args) -> int:
    def change(project):
        source, target = project.disconnect(args.source, args.target)
        return f"disconnected {source} -> {target}", Changes()
    return _edit(args, change)


def _set(args) -> int:
    def change(project):
        if not args.values and args.type is None and args.name is None:
            raise EditError("Give a parameter as name=value, --type or --name")
        name, changes = project.set(args.block, _values(args.values), args.type, args.name)
        said = [*args.values, *([f"type {args.type}"] if args.type else []), *([f"name {args.name}"] if args.name else [])]
        return f"set {name if args.name is None else args.block}: {', '.join(said)}", changes
    return _edit(args, change)


def _remove(args) -> int:
    def change(project):
        name, changes = project.remove(args.block)
        return f"removed {name}", changes
    return _edit(args, change)


def add_commands(commands) -> None:
    def command(name, run, text, more=""):
        sub = commands.add_parser(name, help=text, description=f"{text} {more}".strip())
        sub.add_argument("design", help="a .flow project")
        sub.add_argument("--json", action="store_true", help="print the outcome as JSON")
        sub.set_defaults(run=run)
        return sub

    checked = "An edit that would make wrong hardware is refused, and the file stays as it was."
    new = command("new", _new, "Create an empty design.")
    new.add_argument("--name", help="name of the design, instead of the file name")

    add = command("add", _add, "Add a block.", f"Run flow blocks for the kinds and their parameters. {checked}")
    add.add_argument("kind", help="kind of block, such as gain")
    add.add_argument("name", nargs="?", help="name of the new block. A path such as filter/scale puts it in a subsystem")
    add.add_argument("values", nargs="*", metavar="parameter=value")
    add.add_argument("--type", help=f"type of the first output: {EXAMPLES}")
    add.add_argument("--near", metavar="BLOCK", help="place it to the right of this block")

    ends = "Write an end as block, or block.port if the block has several ports on that side. Use nco/phase for a block in a subsystem."
    connect = command("connect", _connect, "Draw a wire.", f"{ends} The types of the blocks after it follow. {checked}")
    connect.add_argument("source", help="block or block.output")
    connect.add_argument("target", help="block or block.input")

    disconnect = command("disconnect", _disconnect, "Remove a wire.", ends)
    disconnect.add_argument("source", help="block or block.output")
    disconnect.add_argument("target", help="block or block.input")

    set_ = command("set", _set, "Change the parameters, type or name of a block.", checked)
    set_.add_argument("block", help="block, block.output for --type, or . for the parameters of the design")
    set_.add_argument("values", nargs="*", metavar="parameter=value")
    set_.add_argument("--type", help=f"type of the output: {EXAMPLES}")
    set_.add_argument("--name", help="new name")

    remove = command("remove", _remove, "Remove a block and its wires.")
    remove.add_argument("block")
