"""Command line: validate, compile and simulate saved designs."""
import argparse
import json
from pathlib import Path
import sys

from flow_compiler import (DesignFileError, HardwareFault, IRValidationError, VerilogConversionError, compile_design,
                           normalize_and_validate_ir, parse_design, simulate_experiment)

DESIGN_ERROR = 1  # The input was read, but it does not describe usable hardware or stimulus.
USAGE_ERROR = 2   # Wrong arguments, or a file that cannot be read or written.


def _read(path: str) -> bytes:
    return sys.stdin.buffer.read() if path == "-" else Path(path).read_bytes()


def _report(diagnostics: list[dict], as_json: bool, *, success: bool) -> None:
    if as_json:
        print(json.dumps({"success": success, "diagnostics": diagnostics}, indent=2))
        return
    for item in diagnostics:
        path = "/".join(item.get("node_path") or [])
        print(f"{item['severity']}: {item['code']}{' at ' + path if path else ''}: {item['message']}", file=sys.stderr)


def _validate(args) -> None:
    _, diagnostics = normalize_and_validate_ir(parse_design(_read(args.design)))
    _report(diagnostics, args.json, success=True)
    if not args.json:
        print("The design is valid")


def _build(args) -> None:
    design = compile_design(parse_design(_read(args.design)))
    args.output.mkdir(parents=True, exist_ok=True)
    for file in design.files:
        path = args.output / file["filename"]
        # A black box can name its own source files, so never leave the output folder.
        if path.resolve().parent != args.output.resolve():
            raise ValueError(f"Invalid output file name {file['filename']!r}")
        path.write_text(file["content"], encoding="utf-8")
    _report(design.diagnostics, args.json, success=True)
    if not args.json:
        for file in design.files:
            print(args.output / file["filename"])


def _simulate(args) -> None:
    request = {"module": parse_design(_read(args.design)), "units": args.units, "vcd": args.vcd is not None,
               "capture": "all" if args.internal else "ports"}
    if args.inputs:
        try:
            request["inputs"] = json.loads(_read(args.inputs))
        except (ValueError, RecursionError) as error:
            raise DesignFileError(f"{args.inputs} is not a JSON document: {error}") from error
    if args.clocks is not None:
        request["clocks"] = args.clocks
    if args.reset:
        request["controls"] = {"reset": [True] * args.reset}
    result = simulate_experiment(request)
    if args.vcd:
        args.vcd.write_text(result.pop("vcd")["content"], encoding="utf-8")
    text = json.dumps(result, indent=2) + "\n"
    if args.output:
        args.output.write_text(text, encoding="utf-8")
    else:
        sys.stdout.write(text)


def _parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="flow_compiler", description="Compile FlowHDL designs without the editor.",
        epilog="Exit status: 0 success, 1 design or stimulus error, 2 wrong arguments or unreadable file.")
    commands = parser.add_subparsers(dest="command", required=True)

    def command(name, run, text):
        sub = commands.add_parser(name, help=text, description=text)
        sub.add_argument("design", help="a .flow project or flow-ir JSON file, or - for standard input")
        sub.set_defaults(run=run)
        return sub

    validate = command("validate", _validate, "Check a design without generating hardware.")
    validate.add_argument("--json", action="store_true", help="print the diagnostics as JSON")

    build = command("build", _build, "Write the Amaranth source and Verilog.")
    build.add_argument("-o", "--output", type=Path, required=True, help="folder for the generated files")
    build.add_argument("--json", action="store_true", help="print the diagnostics as JSON")

    simulate = command("simulate", _simulate, "Run the generated hardware on a stimulus and print the samples as JSON.")
    simulate.add_argument("--inputs", help='JSON file, for example {"x": [1, 2, 3]}, or - for standard input')
    simulate.add_argument("--units", choices=("raw", "signal"), default="raw",
                          help="raw integers (default), or real values rounded to each input's format")
    simulate.add_argument("--clocks", type=int, help="number of clocks, for a design without inputs")
    simulate.add_argument("--reset", type=int, default=0, metavar="N", help="hold reset for the first N clocks")
    simulate.add_argument("--internal", action="store_true", help="record every signal, not only the ports")
    simulate.add_argument("--vcd", type=Path, help="also write a waveform file")
    simulate.add_argument("-o", "--output", type=Path, help="write the samples to a file")
    return parser


def main(argv: list[str] | None = None) -> int:
    parser = _parser()
    args = parser.parse_args(argv)
    if args.command == "simulate" and args.design == args.inputs == "-":
        parser.error("only one of the design and the inputs can come from standard input")
    try:
        args.run(args)
        return 0
    except (IRValidationError, HardwareFault, VerilogConversionError) as error:
        diagnostics = [item.as_dict() for item in error.diagnostics] if isinstance(error, IRValidationError) \
            else error.diagnostics
        _report(diagnostics, getattr(args, "json", False), success=False)
        return DESIGN_ERROR
    except (DesignFileError, OSError) as error:
        print(f"error: {error}", file=sys.stderr)
        return USAGE_ERROR
    except ValueError as error:
        print(f"error: {error}", file=sys.stderr)
        return DESIGN_ERROR


if __name__ == "__main__":
    sys.exit(main())
