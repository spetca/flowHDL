"""flow synth: resources and clock speed of a design on an FPGA."""
import json
import os
from pathlib import Path

from flow_cli.show import _table
from flow_compiler import normalize_and_validate_ir
from flow_compiler.__main__ import UsageError, _design
from flow_runtime.synthesis import ADAPTERS, options
from flow_runtime.synthesis.execution import execute_synthesis
from flow_runtime.synthesis.tools import PROGRAMS, find_all

LOG_LINES = 15


def _missing(adapter) -> str | None:
    if os.name != "posix":
        return "Local synthesis needs macOS or Linux"
    if find_all(adapter.tools) is None:
        return "It needs " + " and ".join(f"{name} on PATH or in {PROGRAMS[name][0]}" for name in adapter.tools)
    return None


def _targets(args) -> int:
    targets = [{"target": adapter.id, "name": adapter.facts["name"], "available": _missing(adapter) is None, "reason": _missing(adapter),
                "parts": list(adapter.parts), "anyPart": "anyPart" in adapter.facts, "kit": "kit" in adapter.facts,
                "timing": adapter.facts["timing"]} for adapter in ADAPTERS.values()]
    if args.json:
        print(json.dumps({"targets": targets}, indent=2))
        return 0
    for item in targets:
        print(f"{item['target']}: {item['name']}\n  {'ready' if item['available'] else item['reason']}")
        print(f"  parts: {', '.join(item['parts'])}{' or any other full part name' if item['anyPart'] else ''}")
    return 0


def _synth(args) -> int:
    if args.targets:
        return _targets(args)
    if args.design is None or args.target is None:
        raise UsageError("Give a design and --target. Run flow synth --targets to see what this computer can run")
    module = _design(args)
    payload = {"module": module, "target": args.target, "clockMHz": args.clock, **({"part": args.part} if args.part else {}),
               **({"kit": True} if args.kit else {})}
    try:
        adapter, part, _ = options(payload)
    except ValueError as error:
        raise UsageError(f"{error}. Run flow synth --targets for the parts") from None
    normalize_and_validate_ir(module, required_capability="verilog")
    for path in (args.output, args.kit):
        if path and path.is_dir():
            raise UsageError(f"{path} is a folder. Give the name of a file")
        if path and not path.parent.is_dir():
            raise UsageError(f"The folder {path.parent} does not exist")
    if not args.kit and (missing := _missing(adapter)):
        raise UsageError(f"{args.target} cannot run here. {missing}")
    result, _ = execute_synthesis(payload, {} if args.kit else find_all(adapter.tools), adapter.timeout)
    if isinstance(result, bytes):
        args.kit.write_bytes(result)
        print(json.dumps({"success": True, "kit": str(args.kit), "part": part}, indent=2) if args.json else
              f"wrote {args.kit}\n{adapter.facts['kit']['help'].replace('`', '')}")
        return 0
    if not result["success"]:
        if args.json:
            print(json.dumps({"success": False, "diagnostics": [{"code": "E_SYNTHESIS", "severity": "error", "message": result["error"]}],
                              "log": result.get("log", "")}, indent=2))
        else:
            tail = result.get("log", "").rstrip().splitlines()[-LOG_LINES:]
            raise ValueError("\n".join([result["error"], *(f"  {line}" for line in tail)]))
        return 1
    _show(args, adapter, part, result["report"])
    if args.output:
        args.output.write_text(json.dumps(result["report"], indent=2) + "\n", encoding="utf-8")
    return 0


def _show(args, adapter, part: str, report: dict) -> None:
    timing = report.get("timing")
    met = None if timing is None else timing["slackNs"] >= 0
    if args.json:
        shown = ("device", "clockMHz", "resources", "capacity", "timing", "paths", "warnings", "toolVersion", "unmappedMemoryCells")
        print(json.dumps({"success": True, "target": args.target, "timingMet": met,
                          **{key: report[key] for key in shown if key in report}}, indent=2))
        return
    print(f"{report['designName']} on {part} ({adapter.facts['name']})")
    labels, capacity = adapter.facts["resources"], report.get("capacity") or {}
    print("\n".join(_table([[labels.get(name, name), str(count), f"of {capacity[name]}" if name in capacity else ""]
                            for name, count in report["resources"].items()])))
    if timing:
        print(f"  Clock: {timing['fmaxMHz']:.1f} MHz, which {'meets' if met else 'MISSES'} {args.clock:g} MHz by {abs(timing['slackNs']):.2f} ns")
    else:
        print("  Clock: no timing from this target" + ("" if adapter.facts["timing"] == "routed" else ", which only estimates resources"))
    if report.get("paths"):
        path = report["paths"][0]
        size = f"{path['delayNs']:.2f} ns" if "delayNs" in path else f"{path['levels']} levels" if "levels" in path else ""
        print(f"  Longest path: {size} through {', '.join(item['label'] for item in path['trace']) or path['start'] + ' to ' + path['end']}")
    if report["warnings"]:
        print(f"  {len(report['warnings'])} warnings. The first: {report['warnings'][0]}")


def add_commands(commands) -> None:
    text = "Synthesize a design for an FPGA and report its resources and clock speed."
    synth = commands.add_parser("synth", help=text, description=f"{text} The design is synthesized on its own, without a board or pins. "
        "It can take several minutes.", epilog="Exit status: 0 synthesis finished, also if it misses the clock (see timingMet), "
        "1 it failed, 2 wrong arguments or missing tools.")
    synth.add_argument("design", nargs="?", help="a .flow project")
    synth.add_argument("--targets", action="store_true", help="list the targets, their parts and whether their tools are installed")
    synth.add_argument("--target", choices=list(ADAPTERS))
    synth.add_argument("--part", help="FPGA part (default: the first part of the target)")
    synth.add_argument("--clock", type=float, default=125, metavar="MHZ", help="requested clock (default: 125)")
    synth.add_argument("--kit", type=Path, metavar="ZIP", help="write the files for a run on another computer instead")
    synth.add_argument("-o", "--output", type=Path, metavar="FILE", help="write the complete report")
    synth.add_argument("--json", action="store_true", help="print the result as JSON")
    synth.set_defaults(run=_synth)
