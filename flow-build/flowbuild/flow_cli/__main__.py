"""The ``flow`` command: design, test and synthesize without the editor."""
import argparse
import io
from pathlib import Path
import signal
import sys
import threading

from flow_cli import edit, show, synth, test
from flow_compiler import __main__ as compiler
from flow_compiler.version import VERSION
from simulator_tools import add_tool_paths


def _guide() -> str:
    """FLOW_CLI.md, which every copy of Flow holds: a wheel, the installed app and the repository."""
    here = Path(__file__).resolve().parent
    found = [path for path in (here / "FLOW_CLI.md", here.parents[1] / "FLOW_CLI.md", here.parents[2] / "FLOW_CLI.md") if path.is_file()]
    return f"A guide with examples, also for coding agents: {found[0]}" if found else ""


def _interrupt(*_):
    raise KeyboardInterrupt


def main(argv: list[str] | None = None) -> int:
    add_tool_paths()
    for stream in (sys.stdout, sys.stderr):
        if isinstance(stream, io.TextIOWrapper):  # A pipe on Windows cannot hold every name otherwise.
            stream.reconfigure(encoding="utf-8")
    parser = argparse.ArgumentParser(prog="flow", description="Design, test and synthesize FlowHDL designs without the editor.",
        epilog="Every command except simulate, which always prints JSON, takes --json. "
               "Exit status: 0 success, 1 the design or a test failed, 2 wrong arguments or unreadable file. " + _guide())
    parser.add_argument("--version", action="version", version=f"flow {VERSION}")
    commands = parser.add_subparsers(dest="command", required=True, metavar="command")
    show.add_commands(commands)
    edit.add_commands(commands)
    test.add_commands(commands)
    compiler.add_commands(commands)
    synth.add_commands(commands)
    args, rest = parser.parse_known_args(argv)
    # argparse takes parameter=value only before the options. Accept them anywhere.
    if hasattr(args, "values") and rest and all("=" in item and not item.startswith("-") for item in rest):
        args.values += rest
    elif rest:
        parser.error(f"unrecognized arguments: {' '.join(rest)}")
    if threading.current_thread() is threading.main_thread():
        signal.signal(signal.SIGTERM, _interrupt)  # Stop as after Ctrl-C, so that no worker stays behind.
    try:
        return compiler.execute(parser, args)
    except KeyboardInterrupt:
        print("Stopped", file=sys.stderr)
        return 130


if __name__ == "__main__":
    sys.exit(main())
