"""Command line: validate, compile and simulate saved designs."""
import argparse
from contextlib import ExitStack
import json
import os
from pathlib import Path
import sys
from tempfile import TemporaryDirectory

from flow_compiler import (DesignFileError, HardwareFault, IRValidationError, VerilogConversionError, compile_design,
                           normalize_and_validate_ir, parse_design, simulate_experiment)
from flow_compiler.alignment import accepted_offsets, amount, analyze_alignment
from flow_compiler.simulation import ModelLoadError

DESIGN_ERROR = 1  # The input was read, but it does not describe usable hardware or stimulus.
USAGE_ERROR = 2   # Wrong arguments, or a file that cannot be read or written.


class UsageError(ValueError):
    """What was asked for cannot run at all, whatever the design holds."""


def _read(path: str) -> bytes:
    return sys.stdin.buffer.read() if path == "-" else Path(path).read_bytes()


def _design(args) -> dict:
    try:
        return parse_design(_read(args.design))
    except DesignFileError as error:
        raise DesignFileError(f"{args.design}: {error}") from error


def require_new_outputs(outputs: list[Path | None], inputs: list[str | Path | None]) -> None:
    """Refuse an output that would replace what the command reads, any design, or another output."""
    outputs = [path for path in outputs if path]
    sources = [Path(path) for path in inputs if path and str(path) != "-"]
    for index, path in enumerate(outputs):
        if path.is_dir():
            raise UsageError(f"{path} is a folder. Give the name of a file")
        if not path.parent.is_dir():
            raise UsageError(f"The folder {path.parent} does not exist")
        same = any(path.resolve() == source.resolve() or path.exists() and source.exists() and path.samefile(source) for source in sources)
        if same or path.suffix.lower() == ".flow" or path.resolve().suffix.lower() == ".flow":
            raise UsageError(f"{path} is a design or an input of this command, and the output would replace it. Choose another file")
        if path.resolve() in [other.resolve() for other in outputs[:index]]:
            raise UsageError(f"Two outputs have the name {path}. They need different files")


def write_outputs(contents: dict[Path, str | bytes], inputs: list[str | Path | None]) -> None:
    """Write all outputs, each as a new file that takes over the name. Other links to the old file, such as a hard link
    from a design, keep the old content."""
    require_new_outputs(list(contents), inputs)
    staged, directories = [], {}
    with ExitStack() as cleanup:
        for path, content in contents.items():
            content = content.encode("utf-8") if isinstance(content, str) else content
            if path.absolute().parts[1:2] in (("dev",), ("proc",)) or path.exists() and not path.is_file():
                path.write_bytes(content)  # A stream such as /dev/stdout or a named pipe.
                continue
            target = path.resolve()  # A symbolic link stays, and the file that it names is replaced.
            if target.exists() and not os.access(target, os.W_OK):
                raise PermissionError(f"{path} is read-only")
            # Stage the final names together on the destination filesystem. Its own
            # case and Unicode rules detect collisions before we replace any file.
            parent = target.parent.stat()
            key = (parent.st_dev, parent.st_ino)
            if key not in directories:
                directory = TemporaryDirectory(prefix=".flow-", dir=target.parent)
                directories[key] = Path(cleanup.enter_context(directory))
            fresh = directories[key] / target.name
            try:
                with fresh.open("xb") as file:
                    file.write(content)
            except FileExistsError:
                raise UsageError(f"Two outputs have the name {target}. They need different files") from None
            if target.exists():
                fresh.chmod(target.stat().st_mode & 0o777)
            staged.append((fresh, target))
        for fresh, target in staged:
            os.replace(fresh, target)


def _report(diagnostics: list[dict], as_json: bool, *, success: bool) -> None:
    if as_json:
        print(json.dumps({"success": success, "diagnostics": diagnostics}, indent=2))
        return
    for item in diagnostics:
        path = "/".join(item.get("node_path") or [])
        print(f"{item['severity']}: {item['code']}{' at ' + path if path else ''}: {item['message']}", file=sys.stderr)


def _validate(args) -> None:
    _, diagnostics = normalize_and_validate_ir(_design(args))
    _report(diagnostics, args.json, success=True)
    if not args.json:
        print("The design is valid")


def _analyze(args) -> None:
    content = _read(args.design)
    module, _ = normalize_and_validate_ir(parse_design(content))
    result = analyze_alignment(module, accepted_offsets(json.loads(content)["graph"]))
    if args.json:
        print(json.dumps(result, indent=2))
        return
    for path in result["paths"]:
        latency = " or ".join(" + ".join(amount(part["count"], part["unit"]) + (f" of {part['enable']}" if "enable" in part else "")
                                         for part in arrival) or "0 clocks" for arrival in path["latency"]) or "unknown"
        print(f"{path['input']} -> {path['output']}: {latency}{', through a stored state' if path['through_state'] else ''}")
    for block in result["blocks"]:
        if block["state"] != "aligned" and not block["in_library"]:
            print(f"{block['state']}: {block['name']}: {block['message']}")


def _build(args) -> None:
    design = compile_design(_design(args))
    output = args.output.resolve()
    paths = [args.output / file["filename"] for file in design.files]
    for path in paths:
        # A black box names its own source file, so never leave the output folder.
        if path.resolve().parent != output:
            raise ValueError(f"Invalid output file name {path.name!r}")
    args.output.mkdir(parents=True, exist_ok=True)
    stale = sorted({path.name for path in args.output.glob("*.v")} - {path.name for path in paths})
    write_outputs({path: file["content"] for path, file in zip(paths, design.files)}, [args.design])
    warnings = [{"code": "W_OTHER_VERILOG", "severity": "warning", "message":
                 f"The folder also holds Verilog that this build did not write: {', '.join(stale)}"}] if stale else []
    _report([*design.diagnostics, *warnings], args.json, success=True)
    if not args.json:
        for path in paths:
            print(path)


def _simulate(args) -> None:
    require_new_outputs([args.output, args.vcd], [args.design, args.inputs])
    module = _design(args)
    request = {"module": module, "units": args.units, "vcd": args.vcd is not None,
               "capture": "all" if args.internal else "ports"}
    if args.inputs:
        try:
            request["inputs"] = json.loads(_read(args.inputs))
        except (ValueError, RecursionError) as error:
            raise DesignFileError(f"{args.inputs}: Not a JSON document: {error}") from error
    if args.clocks is not None:
        request["clocks"] = args.clocks
    if args.reset:
        request["controls"] = {"reset": [True] * args.reset}
    _report(normalize_and_validate_ir(module)[1], False, success=True)
    result = simulate_experiment(request)
    outputs = {args.vcd: result.pop("vcd")["content"]} if args.vcd else {}
    text = json.dumps(result, indent=2) + "\n"
    if args.output:
        outputs[args.output] = text
    write_outputs(outputs, [args.design, args.inputs])
    if not args.output:
        sys.stdout.write(text)


def _count(text: str) -> int:
    value = int(text)
    if value < 0:
        raise argparse.ArgumentTypeError("must not be negative")
    return value


def add_commands(commands) -> None:
    """Add the compiler's commands to a parser. The complete ``flow`` command has them too."""

    def command(name, run, text):
        sub = commands.add_parser(name, help=text, description=text)
        sub.add_argument("design", help="a .flow project or flow-ir JSON file, or - for standard input")
        sub.set_defaults(run=run)
        return sub

    validate = command("validate", _validate, "Check a design without generating hardware.")
    validate.add_argument("--json", action="store_true", help="print the diagnostics as JSON")

    analyze = command("analyze", _analyze, "List the latency of every path, and blocks whose inputs arrive on different "
                      "clocks. This is advice, so offsets are not errors.")
    analyze.add_argument("--json", action="store_true", help="print the findings as JSON")

    build = command("build", _build, "Write the Amaranth source and Verilog. Other files in the folder stay.")
    build.add_argument("-o", "--output", type=Path, required=True, help="folder for the generated files")
    build.add_argument("--json", action="store_true", help="print the diagnostics as JSON")

    simulate = command("simulate", _simulate, "Run the generated hardware on a stimulus and print the samples as JSON.")
    simulate.add_argument("--inputs", help='JSON file, for example {"x": [1, 2, 3]}, or - for standard input')
    simulate.add_argument("--units", choices=("raw", "signal"), default="raw",
                          help="raw integers (default), or real values rounded to each input's format")
    simulate.add_argument("--clocks", type=int, help="number of clocks, for a design without inputs")
    simulate.add_argument("--reset", type=_count, default=0, metavar="N", help="hold reset for the first N clocks")
    simulate.add_argument("--internal", action="store_true", help="record every signal, not only the ports")
    simulate.add_argument("--vcd", type=Path, help="also write a waveform file")
    simulate.add_argument("-o", "--output", type=Path, help="write the samples to a file")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="flow-compiler", description="Compile FlowHDL designs without the editor.",
        epilog="Exit status: 0 success, 1 design or stimulus error, 2 wrong arguments or unreadable file.")
    add_commands(parser.add_subparsers(dest="command", required=True))
    return execute(parser, parser.parse_args(argv))


def execute(parser: argparse.ArgumentParser, args: argparse.Namespace) -> int:
    """Run the chosen command and turn its errors into an exit status."""
    if args.command == "simulate" and args.design == args.inputs == "-":
        parser.error("only one of the design and the inputs can come from standard input")
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(errors="backslashreplace")  # A console may not be able to print a path or name.
    as_json = getattr(args, "json", False)

    def failed(code, error, status):
        if as_json:
            _report([{"code": code, "severity": "error", "message": str(error)}], True, success=False)
        else:
            print(f"error: {error}", file=sys.stderr)
        return status

    try:
        return args.run(args) or 0
    except IRValidationError as error:
        _report([item.as_dict() for item in error.diagnostics], as_json, success=False)
        return DESIGN_ERROR
    except (HardwareFault, VerilogConversionError) as error:
        _report(error.diagnostics, as_json, success=False)
        return DESIGN_ERROR
    except UsageError as error:
        return failed("E_USAGE", error, USAGE_ERROR)
    except (DesignFileError, OSError) as error:
        return failed("E_FILE", error, USAGE_ERROR)
    except (ValueError, ModelLoadError) as error:
        return failed("E_DESIGN", error, DESIGN_ERROR)


if __name__ == "__main__":
    sys.exit(main())
