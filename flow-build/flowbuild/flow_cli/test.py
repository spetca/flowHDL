"""flow test: run the Python tests of a design, their sweeps and the comparison with the exported Verilog."""
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
import json
import math
from pathlib import Path
import re
import shutil
import sys
import time
import uuid

from flow_cli.editing.project import Project, locked
from flow_compiler.__main__ import UsageError
from flow_compiler.design_file import design_from_document
from flow_compiler.ir_schema import normalize_and_validate_ir
from flow_runtime.job_queue import Limits, close_queue, get_queue
from flow_runtime.sweeps import combination
from simulator_tools import SIMULATORS, inventory

DIRECTIVE = "# flow:script-v1"
SCRIPT_BYTES = 65536
CONSOLE_TAIL = 4000
FAILURES_SHOWN = 20
POLL_SECONDS = 0.05


SCRIPT_RULE = "A test needs a nonempty script of up to 64 KiB"


class Stopped(Exception):
    """The user ended the run."""


def _usable(script: str) -> bool:
    return bool(script.strip()) and len(script.encode()) <= SCRIPT_BYTES


def _wait(item):
    """Wait for a job or a sweep of the queue."""
    while item.state not in ("done", "stopped"):
        time.sleep(POLL_SECONDS)
    if item.state == "stopped":
        raise Stopped


def _finished(job) -> dict:
    """The result of a job, or its error under ``error``."""
    try:
        _wait(job)
        if job.error:
            return {"error": job.error[0]}
        return json.loads((job.directory / "result.json").read_text(encoding="utf-8"))
    finally:
        get_queue().forget([job.id])


def _tail(text: str) -> str:
    return text if len(text) <= CONSOLE_TAIL else f"... {len(text) - CONSOLE_TAIL} earlier characters\n{text[-CONSOLE_TAIL:]}"


def _case_index(plan: dict, wanted: str) -> int:
    """A case by number, or by enough of its values to leave one."""
    if re.fullmatch(r"\d+", wanted):
        if int(wanted) >= plan["total"]:
            raise UsageError(f"There is no case {wanted}. The sweep has cases 0 to {plan['total'] - 1}")
        return int(wanted)
    chosen = [range(len(values)) for values in plan["values"]]
    for item in wanted.split(","):
        name, equals, text = (part.strip() for part in item.partition("="))
        if not equals or name not in plan["names"]:
            raise UsageError(f"Choose a case by number, or by {', '.join(name + '=value' for name in plan['names'])}")
        position = plan["names"].index(name)
        values = plan["values"][position]
        found = [i for i in chosen[position] if text in (str(values[i]), json.dumps(values[i]))]
        if not found:
            raise UsageError(f"The sweep has no {name}={text}. It has {', '.join(map(str, values[:20]))}{' ...' if len(values) > 20 else ''}")
        chosen[position] = found
    count = math.prod(map(len, chosen))
    if count != 1:
        raise UsageError(f"{count} cases have {wanted}. Name more of {', '.join(plan['names'])}")
    index = 0
    for values, (position,) in zip(plan["values"], chosen):
        index = index * len(values) + position
    return index


def _status(result: dict) -> str:
    return "pass" if result.get("pass") else "fail" if result.get("failureKind") == "assertion" else "error"


class TestRun:
    """One test, from its script to the report."""

    def __init__(self, test: dict, module: dict, args):
        self.test, self.module, self.args = test, module, args
        self.stage, self.item = "waiting", None
        script = test["script"]
        self.payload = {"script": script, "module": module, "trusted": True, "integerEncoding": "decimal-string",
                        "legacy": script.split("\n", 1)[0].rstrip("\r") != DIRECTIVE}

    def progress(self) -> str:
        item = self.item
        if item is None:
            return self.stage
        if hasattr(item, "rows"):
            return f"{len(item.rows)} of {item.plan['total']} cases"
        clock, clocks = item.position or (None, None)
        return f"{self.stage}, clock {clock} of {clocks}" if clocks else self.stage

    def _submit(self, stage, kind, payload, **options):
        self.stage, self.item = stage, get_queue().submit(kind, payload, **options)
        return self.item

    def run(self) -> dict:
        started, clock = datetime.now(timezone.utc), time.monotonic()
        name, script = self.test["name"], self.payload["script"]
        if not _usable(script):
            report, files = {"status": "error", "error": SCRIPT_RULE}, None
        else:
            result = _finished(self._submit("running", "script", self.payload))
            if "sweep" in result and self.args.case is not None:
                plan = result["sweep"]
                index = _case_index(plan, self.args.case)
                values = combination(plan["values"], index)
                payload = {**self.payload, "case": {"index": index, "total": plan["total"], "values": values}}
                result = _finished(self._submit(f"running case {index}", "script", payload))
                report, files = self._single(result)
                report = {"case": index, "values": dict(zip(plan["names"], values)), **report}
            elif self.args.case is not None and "success" in result:
                raise UsageError(f"'{name}' has no sweep, so it has no cases" if not result.get("error") else
                                 f"'{name}' ended before its sweep: {result['error'].strip().splitlines()[-1]}")
            elif "sweep" in result:
                report, files = self._sweep(result)
            else:
                report, files = self._single(result)
        report = {"name": name, **report, "durationMs": round((time.monotonic() - clock) * 1000)}
        if self.args.output and files is not None:
            try:
                report["files"] = str(_save(self.test, self.module, files, started))
            except (OSError, UsageError) as error:  # The result still counts, and so do the other tests.
                report["filesError"] = str(error)
        return report

    def _single(self, result: dict) -> tuple[dict, dict]:
        """A test without a sweep, or one case of it."""
        captures = result.get("captures", [])
        report = {"status": _status(result), "error": result.get("error"), "clocks": result.get("clocks", 0),
                  "metrics": {key: value for key, value in (result.get("metadata") or {}).items() if key != "runs"},
                  "console": _tail(result.get("console", "")), "plots": [str(item.get("title") or "Plot") if isinstance(item, dict) else "Plot" for item in result.get("plots") or []]}
        if result.get("diagnostics"):
            report["diagnostics"] = result["diagnostics"]
        if self.args.rtl and (captures or report["status"] == "pass"):
            report["rtl"] = self._compare(captures)
        return report, result

    def _compare(self, captures: list) -> dict:
        """Replay each recording in the exported Verilog. Stop at the first difference."""
        report = {"simulator": self.args.rtl, "status": "match", "samples": 0, "checked": 0, "total": len(captures)}
        if not captures:
            return {**report, "status": "error", "detail": "The test ran no hardware, so there was nothing to compare"}
        for capture in captures:
            payload = {key: capture[key] for key in ("module", "designRevision", "clocks", "signals")}
            payload.update(simulator=self.args.rtl, coverage=self.args.coverage,
                           reset=(capture.get("request") or {}).get("controls", {}).get("reset", []))
            job = self._submit(f"comparing {capture['id']} with the Verilog", "rtl", payload, simulator=self.args.rtl)
            answer = _finished(job)
            if "result" not in answer:
                return {**report, "status": "error", "detail": answer["error"]}
            result = answer["result"]
            if result["mismatch"]:
                return {**report, "status": "mismatch", "mismatch": {**result["mismatch"], "capture": capture["id"]}}
            report["samples"] += result["clocks"]
            report["checked"] += 1
            if result["lineCoverage"]:
                report.setdefault("lineCoverage", []).append(
                    {"capture": capture["id"], "hit": len(result["lineCoverage"]["hits"]), "total": result["lineCoverage"]["total"]})
        return report

    def _sweep(self, result: dict) -> tuple[dict, dict]:
        plan = result["sweep"]
        self.stage = "sweeping"
        self.item = sweep = get_queue().submit_sweep(self.payload, plan, simulator=self.args.rtl, coverage=self.args.coverage)
        try:
            _wait(sweep)
        finally:
            get_queue().forget([sweep.id])
        rows = sorted(sweep.rows, key=lambda row: row["index"])
        counts = {status: sum(row["status"] == status for row in rows) for status in ("pass", "fail", "error")}
        status = "fail" if counts["fail"] else "error" if counts["error"] else "pass"
        problem = None if status == "pass" else f"{plan['total'] - counts['pass']} of {plan['total']} cases did not pass"
        clocks = sum(row["clocks"] for row in rows)
        report = {"status": status, "error": problem, "clocks": clocks, "console": _tail(result.get("console", "")),
                  "cases": {"total": plan["total"], "passed": counts["pass"], "failed": counts["fail"], "errors": counts["error"]},
                  "sweep": {name: values if len(values) <= 20 else f"{len(values)} values, {values[0]} to {values[-1]}"
                            for name, values in zip(plan["names"], plan["values"])},
                  "metrics": _ranges(rows)}
        shown = [_row(plan["names"], row) for row in rows]
        bad = [item for item in shown if item["status"] != "pass" or self.args.rtl and item.get("rtl", {}).get("status") != "match"]
        report["failures"], report["failuresOmitted"] = bad[:FAILURES_SHOWN], max(0, len(bad) - FAILURES_SHOWN)
        if self.args.rows:
            report["rows"] = shown
        if self.args.rtl:
            compared = [row["rtl"] for row in rows if "rtl" in row]
            matched = [item for item in compared if item["status"] == "match"]
            report["rtl"] = {"simulator": self.args.rtl, "samples": sum(item["samples"] for item in matched),
                "status": "match" if len(matched) == plan["total"] else
                          "mismatch" if any(item["status"] == "mismatch" for item in compared) else "error",
                "checked": len(matched), "total": plan["total"]}
            if sweep.line_coverage and sweep.coverage_valid:
                report["rtl"]["lineCoverage"] = {"hit": len(sweep.line_coverage["hits"]), "total": sweep.line_coverage["total"]}
        recorded = {**plan, "rows": rows, **({"simulator": self.args.rtl, "build": sweep.build} if self.args.rtl else {}),
                    **({"lineCoverage": sweep.line_coverage} if self.args.rtl and sweep.line_coverage and sweep.coverage_valid else {})}
        return report, {"success": True, "pass": status == "pass", "error": problem, "clocks": clocks, "signals": {}, "plots": None,
                        "failureKind": {"fail": "assertion", "error": "execution"}.get(status), "console": result.get("console", ""),
                        "metadata": {"cases": plan["total"], "passed": counts["pass"], "failed": counts["fail"], "errors": counts["error"]},
                        "sweep": recorded, "captures": []}


def _row(names: list, row: dict) -> dict:
    return {"case": row["index"], "values": dict(zip(names, row["values"])),
            **{key: row[key] for key in ("status", "error", "metrics", "clocks", "durationMs", "captureHash")},
            **({"rtl": row["rtl"]} if "rtl" in row else {})}


def _ranges(rows: list) -> dict:
    """The smallest and largest value of each number that the cases stored in meta."""
    found: dict[str, list] = {}
    for row in rows:
        for name, value in row["metrics"].items():
            if type(value) in (int, float):
                found.setdefault(name, []).append(value)
    return {name: {"min": min(values), "max": max(values)} for name, values in found.items()}


# ---------------------------------------------------------------- files
def _name_folders(parent: Path, tests: list[dict]) -> None:
    """Give every test a folder of its own, and find out before the tests run if one cannot be used."""
    used = set()
    for test in tests:
        base = name = re.sub(r"[^a-zA-Z0-9_-]+", "_", re.sub(r"\.py$", "", test["name"], flags=re.IGNORECASE))[:60] or "test"
        serial = 2
        while name.lower() in used:  # Some file systems ignore case.
            name, serial = f"{base}_{serial}", serial + 1
        used.add(name.lower())
        test["folder"] = parent / name
        _require_replaceable(test)
    parent.mkdir(parents=True, exist_ok=True)


def _require_replaceable(test: dict) -> None:
    folder = test["folder"]
    if folder.exists():
        try:
            earlier = json.loads((folder / "manifest.json").read_text(encoding="utf-8"))
            known = {"manifest.json", *earlier["files"]}
            same = earlier["format"] == "flow-script-run" and earlier.get("test", {}).get("id") == test["id"]
        except (OSError, ValueError, KeyError, TypeError):
            same = False
        if not same or {path.name for path in folder.iterdir()} - known:
            raise UsageError(f"{folder} holds something other than an earlier run of this test. Choose another folder")


def _save(test: dict, module: dict, result: dict, started: datetime) -> Path:
    """Write what the editor saves for a run, so that Flow can open the folder. Replaces only an earlier run."""
    folder = test["folder"]
    _require_replaceable(test)
    if folder.exists():
        shutil.rmtree(folder)
    files = {"sim.py": test["script"], "design.ir.json": json.dumps(module, indent=2)}
    result = {**result, "captures": [dict(item) for item in result.get("captures", [])]}
    for index, record in enumerate([result, *result["captures"]]):
        vcd = record.pop("vcd", None)
        if vcd:
            record["waveformFile"] = f"run-{max(index, 1)}.vcd"
            files[record["waveformFile"]] = vcd["content"]
    files["results.json"] = json.dumps(result, indent=2)
    files["console.txt"] = result.get("console") or ""
    if result.get("plots"):
        files["plots.flowplot"] = json.dumps({"format": "flow-plots", "formatVersion": 1, "plots": result["plots"]}, indent=2)
    manifest = {"format": "flow-script-run", "formatVersion": 1, "createdAt": started.isoformat(timespec="milliseconds").replace("+00:00", "Z"),
                "outcome": "completed" if result.get("pass") else result.get("failureKind") or "execution", "files": list(files),
                "test": {"id": test["id"], "name": test["name"]},
                "note": "HDL captures are read-only. External Python dependencies/files are not bundled."}
    folder.mkdir(parents=True)
    for name, content in {**files, "manifest.json": json.dumps(manifest, indent=2)}.items():
        (folder / name).write_text(content, encoding="utf-8")
    return folder


def _store(path: Path, test: dict) -> None:
    """Add a test to the project, or replace the script of the test with that name."""
    name = test["name"]
    with locked(path):
        project = Project.read(path)
        tests = list(project.document.get("tests") or [])
        position = next((i for i, item in enumerate(tests) if item.get("name") == name), None)
        stored = {"id": test["id"], "name": name, "script": test["script"]}
        if position is None:
            tests.append(stored)
        else:
            stored["id"] = tests[position].get("id") or stored["id"]
            tests[position] = stored
        project.document["tests"] = tests
        project.save()


# ---------------------------------------------------------------- the command
def _chosen(args, project: Project) -> list[dict]:
    saved = [{"id": item.get("id") or item["name"], "name": item["name"], "script": item["script"]}
             for item in project.document.get("tests") or []]
    if args.script:
        if args.tests:
            raise UsageError("Name tests of the design or give --script, not both")
        script, name = args.script.read_text(encoding="utf-8"), args.save or args.script.stem
        if script.split("\n", 1)[0].rstrip("\r") != DIRECTIVE:
            raise UsageError(f"The first line of {args.script} must be {DIRECTIVE}")
        if args.save and project.document["format"] != "flow-project":
            raise UsageError(f"{args.design} is a flow-ir file, which cannot hold tests")
        if not _usable(script):
            raise UsageError(f"{args.script}: {SCRIPT_RULE}")
        fresh = str(uuid.uuid4()) if args.save else name
        return [{"id": next((item["id"] for item in saved if item["name"] == name), fresh), "name": name, "script": script}]
    if args.save:
        raise UsageError("--save stores the file that --script names")
    if not saved:
        raise UsageError("The design has no tests. Run one from a file with --script")
    for name in args.tests:
        if name not in (item["name"] for item in saved):
            raise UsageError(f"There is no test '{name}'. The design has {', '.join(item['name'] for item in saved)}")
    return [item for item in saved if not args.tests or item["name"] in args.tests]


def _passed(report: dict) -> bool:
    return report["status"] == "pass" and "filesError" not in report and report.get("rtl", {"status": "match"})["status"] == "match"


def _indented(text: str, lines: int = 12) -> str:
    rows = text.rstrip().splitlines()
    return "\n".join("    " + row for row in ([f"... {len(rows) - lines} earlier lines"] if len(rows) > lines else []) + rows[-lines:])


def _print(report: dict) -> None:
    parts = ["PASS" if _passed(report) else "FAIL" if report["status"] in ("pass", "fail") else "ERROR", report["name"]]
    if "case" in report:
        parts.append(f"case {report['case']} ({', '.join(f'{k}={v}' for k, v in report['values'].items())})")
    if "cases" in report:
        parts.append(f"{report['cases']['passed']} of {report['cases']['total']} cases passed")
    parts += [f"{report.get('clocks', 0)} clocks", f"{report['durationMs'] / 1000:.1f} s"]
    rtl = report.get("rtl")
    if rtl:
        parts.append(f"{rtl['simulator']}: {rtl['samples']} samples match" if rtl["status"] == "match" else f"{rtl['simulator']}: {rtl['status']}")
        coverage = rtl.get("lineCoverage")
        for item in [coverage] if isinstance(coverage, dict) else coverage or []:
            parts.append(f"{item['hit']} of {item['total']} Verilog lines ran")
    print("  ".join(parts))
    for name, value in report.get("metrics", {}).items():
        print(f"    {name}: " + (f"{value['min']} to {value['max']}" if "cases" in report else str(value)))
    if report.get("error"):
        print(_indented(report["error"]))
    if rtl and rtl["status"] != "match" and "cases" not in report:
        print(f"    {_difference(rtl)}")
    if report.get("console") and "cases" not in report:
        print(_indented(report["console"], 40))
    for row in report.get("failures", []):
        values = ", ".join(f"{name}={value}" for name, value in row["values"].items())
        detail = row["error"].strip().splitlines()[-1] if row["error"] else _difference(row.get("rtl"))
        print(f"    case {row['case']} ({values}) {row['status'] if row['status'] != 'pass' else 'RTL'}: {detail}")
    if report.get("failuresOmitted"):
        print(f"    and {report['failuresOmitted']} more cases")
    if "files" in report:
        print(f"    saved in {report['files']}")
    if "filesError" in report:
        print(f"    could not save the files: {report['filesError']}")
    sys.stdout.flush()


def _difference(rtl: dict | None) -> str:
    if not rtl:
        return "The case ran no hardware, so there was nothing to compare"
    first = rtl.get("mismatch")
    return (f"{first['capture']}: {first['port']} is {first['actual']} in the Verilog at sample {first['sample']}, and "
            f"{first['expected']} in the model") if first else rtl.get("detail", rtl["status"])


def _test(args) -> int:
    if args.rtl:
        tools = inventory()
        missing = tools["missing"][args.rtl] + ([] if tools["cocotb"] else ["cocotb"])
        if missing:
            raise UsageError(f"--rtl {args.rtl} needs {', '.join(missing)}, which is not on PATH")
    elif args.coverage:
        raise UsageError("--coverage needs --rtl verilator")
    if args.coverage and args.rtl != "verilator":
        raise UsageError("Only Verilator records line coverage")
    project = Project.read(Path(args.design))
    tests = _chosen(args, project)
    if args.case is not None and len(tests) != 1:
        raise UsageError(f"--case needs the name of one test. The design has {', '.join(item['name'] for item in tests)}")
    module = design_from_document(project.document)
    normalize_and_validate_ir(module, required_capability="hardwareSimulation")
    try:
        limits = Limits.parse({"workers": args.workers, "memoryMiB": args.memory, "timeSeconds": args.time_limit})
    except ValueError as error:
        raise UsageError(str(error)) from None
    if args.output:
        _name_folders(args.output, tests)
    if args.save:
        _store(Path(args.design), tests[0])
    get_queue().set_limits(limits)
    runs = [TestRun(test, module, args) for test in tests]
    reports: dict[int, dict] = {}
    live = not args.json and sys.stderr.isatty()
    pool = ThreadPoolExecutor(max_workers=min(len(runs), 32))
    try:
        futures = {pool.submit(run.run): index for index, run in enumerate(runs)}
        while futures:
            done = [future for future in futures if future.done()]
            for future in done:
                index = futures.pop(future)
                reports[index] = future.result()
                if live:
                    print("\r\033[K", end="", file=sys.stderr, flush=True)
                if not args.json:
                    _print(reports[index])
            if futures and live:
                states = [f"{runs[i].test['name']}: {runs[i].progress()}" for i in futures.values()]
                print(f"\r\033[K{'; '.join(states)[:shutil.get_terminal_size().columns - 1]}", end="", file=sys.stderr, flush=True)
            if futures and not done:
                time.sleep(0.2 if live else POLL_SECONDS)
    except KeyboardInterrupt:
        if live:
            print("\r\033[K", end="", file=sys.stderr, flush=True)
        raise
    finally:
        close_queue()
        pool.shutdown(cancel_futures=True)
    ordered = [reports[index] for index in sorted(reports)]
    passed = sum(map(_passed, ordered))
    success = passed == len(ordered)
    if args.json:
        print(json.dumps({"success": success, "passed": passed, "total": len(ordered), "tests": ordered}, indent=2))
    elif len(ordered) > 1:
        print(f"{passed} of {len(ordered)} tests passed")
    return 0 if success else 1


def add_commands(commands) -> None:
    text = "Run the Python tests of a design."
    test = commands.add_parser("test", help=text, description=f"{text} It runs the Python stored in the design, so use it with "
        "designs you trust. Tests and the cases of a sweep run at the same time.",
        epilog="Exit status: 0 every test passed and matched the Verilog, 1 otherwise, 2 wrong arguments, 130 stopped.")
    test.add_argument("design", help="a .flow project")
    test.add_argument("tests", nargs="*", metavar="test", help="names of the tests to run, instead of all")
    test.add_argument("--script", type=Path, metavar="FILE", help="run this Python file as a test of the design")
    test.add_argument("--save", metavar="NAME", help="with --script, also store the file in the design as this test")
    test.add_argument("--case", metavar="CASE", help="run one case of a sweep, by number or by values such as seed=3,gain=2")
    test.add_argument("--rtl", choices=list(SIMULATORS), help="also compare every run with the exported Verilog in this simulator")
    test.add_argument("--coverage", action="store_true", help="with --rtl verilator, count the Verilog lines that ran")
    test.add_argument("--rows", action="store_true", help="with --json, include every case of a sweep and not only the failures")
    test.add_argument("-o", "--output", type=Path, metavar="FOLDER", help="save the results, signals, waveforms and plots of each test")
    test.add_argument("--workers", type=int, help="how many cases run at the same time (default: the cores less two)")
    test.add_argument("--memory", type=int, metavar="MIB", help="memory for all tests together (default: half of the computer's)")
    test.add_argument("--time-limit", type=int, metavar="SECONDS", help="stop a test or case after this time (default: no limit)")
    test.add_argument("--json", action="store_true", help="print the results as JSON")
    test.set_defaults(run=_test)
