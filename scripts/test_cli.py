"""The flow command as an agent uses it: every command, its JSON and its exit status. Add --rtl to replay in Icarus."""
from concurrent.futures import ThreadPoolExecutor
import json
import os
from pathlib import Path
import re
import shutil
import signal
import subprocess
import sys
import tempfile
import time
import unittest

ROOT = Path(__file__).resolve().parents[1]
BACKEND = ROOT / "flow-build/flowbuild"
FLOW = [str(ROOT / "flow-build/bin/flow.cmd")] if os.name == "nt" else [str(ROOT / "flow-build/bin/flow")]
TRANSLATOR = ROOT / "site/media/frequency_translator.flow"
GUIDE = (ROOT / "FLOW_CLI.md").read_text(encoding="utf-8")
RTL = "--rtl" in sys.argv
if RTL:
    sys.argv.remove("--rtl")


def flow(*arguments, cwd=None, env=None):
    result = subprocess.run([*FLOW, *map(str, arguments)], cwd=cwd, capture_output=True, encoding="utf-8", env={**os.environ, **(env or {})})
    return result.returncode, result.stdout, result.stderr


class Command(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.work = Path(directory.name)
        self.design = self.work / "design.flow"

    def ok(self, *arguments, status=0):
        got, out, err = flow(*arguments, cwd=self.work)
        self.assertEqual(got, status, f"{arguments}\n{out}{err}")
        return out if status == 0 else out + err

    def json(self, *arguments, status=0):
        got, out, err = flow(*arguments, "--json", cwd=self.work)
        self.assertEqual((got, err), (status, ""), f"{arguments}\n{out}{err}")
        return json.loads(out)

    def script(self, text, name="check.py"):
        (self.work / name).write_text("# flow:script-v1\n" + text, encoding="utf-8")
        return name

    def scaler(self):
        """The design that FLOW_CLI.md builds."""
        commands = next(block for block in re.findall(r"```sh\n(.*?)```", GUIDE, re.DOTALL) if "flow new" in block)
        for line in commands.splitlines():
            self.ok(*line.partition("#")[0].split()[1:])
        return self.work / "scaler.flow"


class Guide(Command):
    def test_the_example_of_the_guide(self):
        design = self.scaler()
        script = re.search(r"```python\n(.*?)```", GUIDE, re.DOTALL)[1]
        (self.work / "check.py").write_text(script, encoding="utf-8")
        report = self.json("test", design, "--script", "check.py", "--save", "check", *(["--rtl", "icarus"] if RTL else []))
        self.assertEqual(report["tests"][0]["cases"], {"total": 8, "passed": 8, "failed": 0, "errors": 0})
        self.assertEqual(self.json("show", design)["tests"], ["check"])
        self.assertEqual(self.json("test", design, "check", "--case", "seed=1,level=0.5")["tests"][0]["case"], 5)

    def test_every_command_of_the_guide_exists(self):
        known = set(re.findall(r"^    (\w+)  ", self.ok("--help"), re.MULTILINE)) | {"disconnect"}
        for line in re.findall(r"^flow (.*)", GUIDE, re.MULTILINE):
            self.assertIn(line.split()[0], known)
        for name in known:
            shown = self.ok(name, "--help")
            for option in {option for line in re.findall(rf"^flow {name} (.*?)(?: #.*)?$", GUIDE, re.MULTILINE) for option in re.findall(r"--\w+", line)}:
                self.assertIn(option, shown)


class Reading(Command):
    def test_blocks(self):
        blocks = self.json("blocks")["blocks"]
        self.assertGreater(len(blocks), 30)
        text = self.ok("blocks")
        for block in blocks:
            self.assertIn(block["kind"], text)
        for kind in ("gain", "ram", "muxN"):
            self.assertTrue(self.ok("blocks", kind).startswith(f"{kind}: "))
        self.assertEqual(self.json("blocks", "delay")["kind"], "delay")
        self.assertIn("Did you mean muxN", self.ok("blocks", "muxn", status=1))

    def test_show(self):
        text = self.ok("show", TRANSLATOR)
        for part in ("nco -> mixer.din_1", "cs16.15", "linked to flow.nco", "translate"):
            self.assertIn(part, text)
        self.assertNotIn("nco/phase ", text)
        self.assertIn("nco/phase ", self.ok("show", TRANSLATOR, "--all"))
        shown = self.json("show", TRANSLATOR)
        self.assertEqual((shown["openInputs"], shown["diagnostics"]), ([], []))
        self.assertIn(["nco", "mixer.din_1"], [[*wire.values()] if isinstance(wire, dict) else wire for wire in shown["wires"]])
        self.assertTrue(self.ok("show", TRANSLATOR, "--test", "translate").startswith("# flow:script-v1"))
        self.ok("show", TRANSLATOR, "nothere", status=1)
        # A design with a wire from nowhere is when this command is needed most.
        broken = json.loads(TRANSLATOR.read_bytes())
        broken["graph"]["edges"][0]["source"] = "ghost"
        self.design.write_text(json.dumps(broken), encoding="utf-8")
        self.assertIn("ghost.", self.ok("show", self.design))
        self.assertIn("E_EDGE_ENDPOINT", [item["code"] for item in self.json("show", self.design)["diagnostics"]])
        self.ok("show", self.work / "missing.flow", status=2)

    def test_shows_every_shipped_design(self):
        for path in sorted((ROOT / "flow-hdl/public/coreModules").glob("*.json"))[::6]:
            with self.subTest(path.name):
                self.assertEqual(self.json("show", path, "--all")["diagnostics"], [])


class Editing(Command):
    def test_output_and_status(self):
        design = self.scaler()
        before = design.read_bytes()
        refused = self.json("connect", design, "x", "y", status=1)
        self.assertIs(refused["success"], False)
        self.assertIn("already driven by hold", refused["diagnostics"][0]["message"])
        self.json("add", design, "gain", "--type", "nonsense", status=1)
        self.ok("set", design, "scale", status=1)
        self.ok("new", design, status=2)  # Never replaces a design.
        self.assertEqual(design.read_bytes(), before)
        answer = self.json("set", design, "x", "--type", "s4")
        self.assertEqual([item["port"] for item in answer["changedTypes"]], ["x", "scale", "hold", "y"])
        self.json("set", design, "scale", "--name", "first", "gain=-5")  # Values also after an option.
        self.assertIn("gain=-5", self.ok("show", design))
        self.assertEqual(self.json("remove", design, "first")["removedWires"], [["x", "first"], ["first", "hold"]])
        self.assertEqual(self.json("show", design)["openInputs"], ["hold"])
        self.ok("validate", design, status=1)
        self.ok("add", self.design, "gain", status=2)
        self.ok("add", design, "gain", "--nosuch", status=2)


class Testing(Command):
    def test_passes_and_fails(self):
        design = self.scaler()
        good = self.script("run = sim.simulate({'x': [1, 2, 3, 0]})\nassert run['y'].raw_real[1:] == (3, 6, 9)\nprint('fine')\nmeta['n'] = 3\n")
        report = self.json("test", design, "--script", good)["tests"][0]
        self.assertEqual((report["name"], report["status"], report["clocks"], report["metrics"], report["console"]), ("check", "pass", 4, {"n": 3}, "fine\n"))
        bad = self.script("run = sim.simulate({'x': [1, 2]})\nassert run['y'].raw_real[1] == 4, 'wrong gain'\n")
        report = self.json("test", design, "--script", bad, status=1)["tests"][0]
        self.assertEqual(report["status"], "fail")
        self.assertIn("wrong gain", report["error"])
        self.assertRegex(self.ok("test", design, "--script", bad, status=1), r"^FAIL  check[\s\S]*wrong gain")
        self.assertEqual(self.json("test", design, "--script", self.script("nonsense\n"), status=1)["tests"][0]["status"], "error")

    def test_several_tests_of_a_design(self):
        design = self.scaler()
        for name, text in (("b", "assert False\n"), ("a", "sim.simulate({'x': [1]})\n")):
            self.ok("test", design, "--script", self.script(text), "--save", name, status=int(name == "b"))
        report = self.json("test", design, status=1)
        self.assertEqual([(item["name"], item["status"]) for item in report["tests"]], [("b", "fail"), ("a", "pass")])
        self.assertEqual((report["success"], report["passed"], report["total"]), (False, 1, 2))
        self.ok("test", design, "a")
        self.assertIn("1 of 2 tests passed", self.ok("test", design, status=1))

    def test_sweep_reports_only_what_matters(self):
        design = self.scaler()
        script = self.script("p = sweep(level=range(30), sign=[-1, 1])\nrun = sim.simulate({'x': [p.level]})\nmeta['level'] = p.level\nassert p.level < 4\n")
        report = self.json("test", design, "--script", script, status=1)["tests"][0]
        self.assertEqual(report["cases"], {"total": 60, "passed": 8, "failed": 52, "errors": 0})
        self.assertEqual((len(report["failures"]), report["failuresOmitted"]), (20, 32))
        self.assertEqual(report["failures"][0]["values"], {"level": 4, "sign": -1})
        self.assertEqual(report["metrics"], {"level": {"min": 0, "max": 29}})
        self.assertNotIn("rows", report)
        self.assertEqual(len(self.json("test", design, "--script", script, "--rows", "--workers", "2", status=1)["tests"][0]["rows"]), 60)
        one = self.json("test", design, "--script", script, "--case", "8", status=1)["tests"][0]
        self.assertEqual((one["case"], one["values"]), (8, {"level": 4, "sign": -1}))
        self.assertIn("2 cases have", self.ok("test", design, "--script", script, "--case", "level=3", status=2))

    def test_simulate_never_replaces_its_design(self):
        design = self.scaler()
        before = design.read_bytes()
        (self.work / "in.json").write_text('{"x": [1]}', encoding="utf-8")
        for arguments in (["-o", design.name], ["--vcd", design.name], ["-o", "in.json"], ["-o", "other.flow"], ["-o", "a", "--vcd", "a"]):
            self.ok("simulate", design, "--inputs", "in.json", *arguments, status=2)
        self.ok("simulate", design, "--inputs", "in.json", "-o", "out.json")
        self.assertEqual(design.read_bytes(), before)

    def test_output_names_that_differ_only_in_case(self):
        design = self.scaler()
        (self.work / "in.json").write_text('{"x": [1]}', encoding="utf-8")
        lower, upper = self.work / "sample.json", self.work / "SAMPLE.json"
        lower.write_bytes(b"previous report")
        args = ("simulate", design, "--inputs", "in.json", "--vcd", lower, "-o", upper)
        if upper.exists():
            self.ok(*args, status=2)
            self.assertEqual(lower.read_bytes(), b"previous report")
        else:
            self.ok(*args)
            self.assertIn(b"$timescale", lower.read_bytes())
            self.assertIs(json.loads(upper.read_bytes())["success"], True)
        self.assertEqual(list(self.work.glob(".flow-*")), [])

    def test_outputs_that_are_links(self):
        """An output takes over its name. It never writes into a file that has other names."""
        design = self.scaler()
        before = design.read_bytes()
        (self.work / "in.json").write_text('{"x": [1]}', encoding="utf-8")
        self.ok("build", design, "-o", "rtl")
        verilog = next((self.work / "rtl").glob("*.v"))
        built = verilog.read_bytes()
        other = self.work / "other.flow"
        other.write_bytes(before)
        for source in (design, other):
            verilog.unlink()
            os.link(source, verilog)
            self.ok("build", design, "-o", "rtl", status=2 if source == design else 0)
            self.assertEqual((design.read_bytes(), other.read_bytes()), (before, before))
        self.assertEqual(verilog.read_bytes(), built)
        os.link(design, self.work / "rtl/design.flow")
        if os.name != "nt":
            verilog.unlink()
            verilog.symlink_to("design.flow")
            self.ok("build", design, "-o", "rtl", status=2)
            self.assertEqual((self.work / "rtl/design.flow").read_bytes(), before)
        # Two outputs that are one file, and an output that is also a design this command does not read.
        (self.work / "a.json").write_text("old", encoding="utf-8")
        os.link(self.work / "a.json", self.work / "b.vcd")
        os.link(self.work / "a.json", self.work / "c.txt")
        self.ok("simulate", design, "--inputs", "in.json", "-o", "a.json", "--vcd", "b.vcd")
        self.assertIn("probeManifest", json.loads((self.work / "a.json").read_bytes()))
        self.assertIn("$timescale", (self.work / "b.vcd").read_text(encoding="utf-8"))
        self.assertEqual((self.work / "c.txt").read_text(encoding="utf-8"), "old")
        os.link(other, self.work / "d.json")
        self.ok("simulate", design, "--inputs", "in.json", "-o", "d.json")
        self.assertEqual((design.read_bytes(), other.read_bytes()), (before, before))
        self.assertEqual([path for path in self.work.rglob(".flow-*")], [])
        if os.name != "nt":
            target = self.work / "target.json"
            target.write_text("old", encoding="utf-8")
            target.chmod(0o640)
            (self.work / "link.json").symlink_to(target)
            self.ok("simulate", design, "--inputs", "in.json", "-o", "link.json")
            self.assertTrue((self.work / "link.json").is_symlink())
            self.assertEqual((json.loads(target.read_bytes())["success"], target.stat().st_mode & 0o777), (True, 0o640))
            self.assertIn("probeManifest", self.ok("simulate", design, "--inputs", "in.json", "-o", "/dev/stdout"))

    def test_what_cannot_run(self):
        design = self.scaler()
        script = self.script("sim.simulate({'x': [1]})\n")
        self.assertIn("no tests", self.ok("test", design, status=2))
        self.assertIn("translate", self.ok("test", TRANSLATOR, "nothere", status=2))
        self.assertIn("has no sweep", self.ok("test", design, "--script", script, "--case", "1", status=2))
        self.assertIn("coverage", self.ok("test", design, "--script", script, "--coverage", status=2))
        self.ok("test", design, "--script", "missing.py", status=2)
        self.ok("test", design, "--script", script, "--workers", "0", status=2)
        (self.work / "plain.py").write_text("sim.simulate({'x': [1]})\n", encoding="utf-8")
        self.assertIn("first line", self.ok("test", design, "--script", "plain.py", status=2))
        self.ok("disconnect", design, "hold", "y")
        self.assertEqual(self.json("test", design, "--script", script, status=1)["diagnostics"][0]["code"], "E_INPUT_UNCONNECTED")

    def test_time_limit_and_stop(self):
        design = self.scaler()
        endless = self.script("import time\ntime.sleep(600)\n")
        report = self.json("test", design, "--script", endless, "--time-limit", "1", status=1)["tests"][0]
        self.assertEqual(report["status"], "error")
        self.assertRegex(report["error"], "(?i)second|time")
        if os.name == "nt":
            return
        for number in (signal.SIGINT, signal.SIGTERM):
            marker = self.work / f"worker-{number}"
            script = self.script(f"import os, time\nopen({str(marker)!r}, 'w').write(str(os.getpid()))\ntime.sleep(600)\n")
            process = subprocess.Popen([*FLOW, "test", str(design), "--script", script], cwd=self.work, stderr=subprocess.PIPE, text=True)
            for _ in range(200):
                if marker.exists() and marker.read_text():
                    break
                time.sleep(0.05)
            process.send_signal(number)
            _, err = process.communicate(timeout=20)
            self.assertEqual((process.returncode, err.strip()), (130, "Stopped"))
            with self.assertRaises(ProcessLookupError):  # Nothing keeps running.
                os.kill(int(marker.read_text()), 0)

    def test_saved_runs_open_in_the_editor(self):
        design = self.scaler()
        single = self.script("sim.simulate({'x': [1, 2]})\nplot([1, 2], title='Ramp')\n", "single.py")
        sweep = self.script("p = sweep(a=[1, 2])\nsim.simulate({'x': [p.a]})\n", "sweep.py")
        for script in (single, single, sweep):  # The second run replaces the first.
            self.ok("test", design, "--script", script, "-o", "runs")
        program = f"""
import {{readFileSync, readdirSync}} from 'node:fs';
import {{parseSavedRun}} from '{(ROOT / "flow-hdl/src/lib/SavedRun.ts").as_uri()}';
console.log(JSON.stringify(process.argv.slice(1).map(folder => parseSavedRun(
    Object.fromEntries(readdirSync(folder).map(name => [name, readFileSync(folder + '/' + name, 'utf8')]))))));"""
        runs = json.loads(subprocess.check_output(["node", "--input-type=module", "-e", program, str(self.work / "runs/single"),
                                                   str(self.work / "runs/sweep")], encoding="utf-8"))
        self.assertEqual(len(runs), 2)
        self.assertIn("Ramp", json.dumps(runs[0]))

    def test_a_rejected_command_stores_nothing(self):
        design = self.scaler()
        script = self.script("sim.simulate({'x': [1]})\n")
        self.ok("test", design, "--script", script, "--save", "check")
        before = design.read_bytes()
        sweep = self.script("p = sweep(a=[1, 2])\nsim.simulate({'x': [p.a]})\n", "sweep.py")
        for arguments in (["--case", "99"], ["--case", "b=1"], ["--workers", "0"], ["--coverage"]):
            self.ok("test", design, "--script", sweep, "--save", "check", *arguments, status=2)
        self.ok("test", design, "--script", script, "--save", "check", "--case", "1", status=2)
        self.assertEqual(design.read_bytes(), before)
        self.ok("test", design, "--script", sweep, "--save", "check", "--case", "1")
        self.assertIn("sweep(", self.ok("show", design, "--test", "check"))

    def test_saved_runs_never_replace_edited_files(self):
        design = self.scaler()
        script = self.script("sim.simulate({'x': [1]})\n")
        self.ok("test", design, "--script", script, "--save", "check")
        runs = self.work / "runs"

        def saved():
            return Path(self.json("test", design, "-o", "runs")["tests"][0]["files"]).name
        self.assertEqual([saved(), saved()], ["check", "check"])  # An unchanged run is replaced.
        for number, change in enumerate((lambda folder: (folder / "sim.py").write_text("mine", encoding="utf-8"),
                                         lambda folder: (folder / "notes.txt").write_text("mine", encoding="utf-8"),
                                         lambda folder: (folder / "results.json").unlink(),
                                         lambda folder: (folder / "manifest.json").write_text(
                                             (folder / "manifest.json").read_text(encoding="utf-8").replace("read-only", "mine"), encoding="utf-8")), 1):
            folder = runs / ("check" if number == 1 else f"check_{number}")
            change(folder)
            before = {path.name: path.read_bytes() for path in folder.iterdir()}
            self.assertEqual(saved(), f"check_{number + 1}")
            self.assertEqual({path.name: path.read_bytes() for path in folder.iterdir()}, before)
        self.assertEqual(saved(), "check_5")
        self.assertEqual([path.name for path in runs.iterdir() if path.name.startswith(".")], [])
        self.ok("test", design, "--script", script, "--save", "check!")
        folders = [Path(item["files"]).name for item in self.json("test", design, "-o", "more")["tests"]]
        self.assertEqual(sorted(folders), ["check", "check_"])
        (self.work / "file").write_text("keep", encoding="utf-8")
        self.ok("test", design, "-o", "file", status=2)

    def test_a_slow_save_keeps_newer_work(self):
        """Two commands that overlap. The one that started first ends last, and it must not replace what the other stored."""
        design = self.scaler()
        waiting = ("import pathlib, time\nroot = pathlib.Path(%r)\n(root / 'started').touch()\n"
                   "while not (root / 'go').exists(): time.sleep(0.05)\nsim.simulate({'x': [1]})\n" % str(self.work))
        slow, quick = self.script(waiting, "slow.py"), self.script("sim.simulate({'x': [2]})\n", "quick.py")

        def overlap(change):
            """Start the slow command, make the change while it runs, and return its status and report."""
            for name in ("started", "go"):
                (self.work / name).unlink(missing_ok=True)
            with ThreadPoolExecutor(1) as pool:
                running = pool.submit(flow, "test", design, "--script", slow, "--save", "check", "-o", "runs", "--json", cwd=self.work)
                try:
                    limit = time.monotonic() + 60
                    while not (self.work / "started").exists():
                        self.assertFalse(running.done() or time.monotonic() > limit, "the slow test did not start")
                        time.sleep(0.05)
                    change()
                finally:
                    (self.work / "go").touch()
                status, out, _ = running.result()
            return status, json.loads(out)["tests"][0]

        def stored():
            return [item["script"] for item in json.loads(design.read_bytes())["tests"] if item["name"] == "check"]

        def store_quick():
            self.ok("test", design, "--script", quick, "--save", "check", "-o", "runs")
        for case in ("a new name", "a stored test"):
            with self.subTest(case):
                status, report = overlap(store_quick)
                self.assertEqual((status, report["status"]), (1, "pass"))
                self.assertIn("changed while this one ran", report["saveError"])
                self.assertEqual(stored(), [(self.work / quick).read_text(encoding="utf-8")])
                # The files of the newer run stay too, and the report names the folder of this one.
                self.assertEqual((self.work / "runs/check/sim.py").read_text(encoding="utf-8"), stored()[0])
                self.assertEqual((self.work / report["files"] / "sim.py").read_text(encoding="utf-8"), (self.work / slow).read_text(encoding="utf-8"))
                self.ok("test", design, "--script", self.script("sim.simulate({'x': [3]})\n", "third.py"), "--save", "check")

        def delete():
            document = json.loads(design.read_bytes())
            document["tests"] = []
            design.write_text(json.dumps(document), encoding="utf-8")
        status, report = overlap(delete)
        self.assertEqual((status, stored()), (1, []))
        # A change elsewhere in the design is no conflict, and both changes stay.
        status, report = overlap(lambda: self.ok("add", design, "gain", "extra"))
        self.assertEqual((status, stored()), (0, [(self.work / slow).read_text(encoding="utf-8")]), report)
        self.assertIn("extra", design.read_text(encoding="utf-8"))

    def test_malformed_tests(self):
        document = json.loads(self.scaler().read_bytes())
        good = {"id": "g", "name": "good", "script": "# flow:script-v1\nsim.simulate({'x': [1]})\n"}
        document["tests"] = [good, {"id": "a", "name": "no script"}, {"script": "pass"}, None, {"name": "number", "script": 5},
                             {"name": "half", "script": "# flow:script-v1\n'\ud800'"}]
        self.design.write_text(json.dumps(document), encoding="utf-8")
        self.assertIs(self.json("test", self.design, "good")["success"], True)
        report = self.json("test", self.design, status=1)
        self.assertEqual([(item["name"], item["status"]) for item in report["tests"]],
                         [("good", "pass"), ("no script", "error"), ("test 3", "error"), ("test 4", "error"), ("number", "error"), ("half", "error")])
        self.assertIn("Test 2 of the design has no valid script", report["tests"][1]["error"])
        self.assertEqual(len(self.json("show", self.design)["tests"]), 6)
        self.json("show", self.design, "--test", "no script", status=1)
        self.ok("test", self.design, "--script", self.script("sim.simulate({'x': [1]})\n"), "--save", "good")
        self.assertEqual(json.loads(self.design.read_bytes())["tests"][1:4], document["tests"][1:4])  # What nobody touched stays.
        document["tests"] = {"good": good}
        self.design.write_text(json.dumps(document), encoding="utf-8")
        self.assertIn("not a list", self.json("test", self.design, status=1)["tests"][0]["error"])

    @unittest.skipIf(os.name == "nt", "replaces Icarus with a shell script")
    @unittest.skipUnless(RTL, "needs Icarus")
    def test_saved_run_keeps_a_failed_comparison(self):
        """A simulator that fails, and one that gives other values, must show in the files and not only in the exit status."""
        design = self.scaler()
        single = self.script("sim.simulate({'x': [1, 2, 3]})\n", "single.py")
        sweep = self.script("p = sweep(a=[1, 2])\nsim.simulate({'x': [p.a, 2, 3]})\n", "sweep.py")
        tools = self.work / "tools"
        tools.mkdir()
        # Break the simulator, or the Verilog that it reads.
        broken = "#!/bin/sh\nexit 1\n"
        wrong = ("#!/bin/sh\nfor file; do case $file in *scaler*.v) sed \"s/3'h3/3'h2/\" \"$file\" > \"$file.new\" && "
                 f"mv \"$file.new\" \"$file\" ;; esac; done\nexec {shutil.which('iverilog')} \"$@\"\n")
        for content, status, outcome in ((broken, "error", "execution"), (wrong, "mismatch", "assertion"), (None, "match", "completed")):
            (tools / "iverilog").unlink(missing_ok=True)
            if content:
                (tools / "iverilog").write_text(content, encoding="utf-8")
                (tools / "iverilog").chmod(0o755)
            for script in (single, sweep):
                with self.subTest(status, script=script):
                    code, out, err = flow("test", design, "--script", script, "--rtl", "icarus", "-o", "runs", "--json", cwd=self.work,
                                          env={"PATH": f"{tools}{os.pathsep}{os.environ['PATH']}"})
                    self.assertEqual((code, err), (int(status != "match"), ""), out)
                    report = json.loads(out)["tests"][0]
                    folder = self.work / report["files"]
                    results = json.loads((folder / "results.json").read_text(encoding="utf-8"))
                    self.assertEqual((report["rtl"]["status"], results["rtl"]["status"], results["pass"]), (status, status, status == "match"))
                    self.assertEqual(json.loads((folder / "manifest.json").read_text(encoding="utf-8"))["outcome"], outcome)
                    self.assertEqual("comparison with the Verilog" in (results["error"] or ""), status != "match")

    def test_older_test_with_a_plain_plot(self):
        document = json.loads(self.scaler().read_bytes())
        document["tests"] = [{"id": "old", "name": "old", "script":
            "inputs = {'x': [1, 2]}\ndef verify(signals, clocks):\n    return {'plots': [{'data': [1, 2]}]}\n"}]
        self.design.write_text(json.dumps(document), encoding="utf-8")
        self.assertEqual(self.json("test", self.design)["tests"][0]["status"], "pass")

    @unittest.skipUnless(RTL, "needs Icarus")
    def test_verilog(self):
        report = self.json("test", TRANSLATOR, "--rtl", "icarus")["tests"][0]
        self.assertEqual((report["cases"]["passed"], report["rtl"]["status"], report["rtl"]["checked"]), (36, "match", 36))
        single = self.json("test", TRANSLATOR, "--case", "3", "--rtl", "icarus")["tests"][0]
        self.assertEqual((single["rtl"]["status"], single["rtl"]["samples"]), ("match", 258))
        # A test that ran nothing did not verify the Verilog.
        idle = self.json("test", self.scaler(), "--script", self.script("pass\n"), "--rtl", "icarus", status=1)["tests"][0]
        self.assertEqual((idle["status"], idle["rtl"]["status"]), ("pass", "error"))

    def test_missing_simulator(self):
        if os.name == "nt" or shutil.which("vsim"):
            self.skipTest("needs a computer without Questa")
        self.assertIn("vsim", self.ok("test", TRANSLATOR, "--rtl", "questa", status=2))


@unittest.skipIf(os.name == "nt", "Local synthesis needs macOS or Linux")
class Synthesis(Command):
    def test_targets_and_errors(self):
        targets = {item["target"]: item for item in self.json("synth", "--targets")["targets"]}
        self.assertEqual(set(targets), {"xc7", "ecp5", "vivado"})
        self.ok("synth", TRANSLATOR, status=2)
        (self.work / "folder").mkdir()
        for option in ("-o", "--kit"):
            self.assertIn("is a folder", self.ok("synth", TRANSLATOR, "--target", "vivado", option, "folder", status=2))
        self.assertIn("part", self.ok("synth", TRANSLATOR, "--target", "ecp5", "--part", "nonsense", status=2))
        self.assertIn("clock", self.ok("synth", TRANSLATOR, "--target", "vivado", "--clock", "-1", "--kit", "k.zip", status=2).lower())

    def test_kit(self):
        self.assertIs(self.json("synth", TRANSLATOR, "--target", "vivado", "--kit", "kit.zip")["success"], True)
        shutil.unpack_archive(self.work / "kit.zip", self.work / "kit")
        self.assertTrue((self.work / "kit/run.tcl").is_file())

    def test_never_replaces_a_design(self):
        design, other = self.scaler(), self.work / "other.flow"
        before = design.read_bytes()
        plain, linked, hard = self.work / "design.json", self.work / "link.zip", self.work / "hard.zip"
        plain.write_bytes(before)
        linked.symlink_to(design)
        os.link(design, hard)
        for source, output in ((design, design), (design, linked), (design, hard), (design, other), (plain, plain)):
            for option in ("--kit", "-o"):
                with self.subTest(option, output=output.name):
                    self.assertIn("would replace it", self.ok("synth", source, "--target", "vivado", option, output, status=2))
        self.assertEqual((design.read_bytes(), plain.read_bytes(), other.exists()), (before, before, False))

    def test_report_write_failure_returns_one_json_error(self):
        from contextlib import redirect_stdout
        from io import StringIO
        from unittest import mock

        with mock.patch.object(sys, "path", [str(BACKEND), *sys.path]):
            from flow_cli import synth
            from flow_cli.__main__ import main
        output = StringIO()
        result = {"success": True, "report": {}}
        with (mock.patch.object(synth, "find_all", return_value={}),
              mock.patch.object(synth, "execute_synthesis", return_value=(result, 200)),
              mock.patch.object(synth, "write_outputs", side_effect=PermissionError("read-only report")),
              mock.patch.object(signal, "signal"), redirect_stdout(output)):
            code = main(["synth", str(TRANSLATOR), "--target", "xc7", "--json", "-o", str(self.work / "report.json")])
        self.assertEqual(code, 2)
        report = json.loads(output.getvalue())
        self.assertFalse(report["success"])
        self.assertEqual(report["diagnostics"][0]["code"], "E_FILE")

    def test_a_tool_that_fails(self):
        tool = self.work / "yosys"
        tool.write_text("#!/bin/sh\necho broken tool >&2\nexit 1\n", encoding="utf-8")
        tool.chmod(0o755)
        status, out, _ = flow("synth", self.scaler(), "--target", "xc7", "--json", env={"FLOW_SYNTH_YOSYS": str(tool)})
        self.assertEqual((status, json.loads(out)["diagnostics"][0]["code"]), (1, "E_SYNTHESIS"))


    def test_stop(self):
        marker, tool = self.work / "started", self.work / "yosys"
        tool.write_text(f"#!/bin/sh\necho $$ > '{marker}.new'; mv '{marker}.new' '{marker}'\nexec sleep 600\n", encoding="utf-8")
        tool.chmod(0o755)
        process = subprocess.Popen([*FLOW, "synth", str(self.scaler()), "--target", "xc7"], cwd=self.work, stderr=subprocess.PIPE, text=True,
                                   env={**os.environ, "FLOW_SYNTH_YOSYS": str(tool)})
        for _ in range(400):
            if marker.exists():
                break
            time.sleep(0.05)
        process.send_signal(signal.SIGINT)
        _, err = process.communicate(timeout=20)
        self.assertEqual((process.returncode, err.strip()), (130, "Stopped"))
        for _ in range(40):
            try:
                os.kill(int(marker.read_text()), 0)
            except ProcessLookupError:
                return
            time.sleep(0.05)
        self.fail("The synthesis tool kept running")


class Launcher(Command):
    @unittest.skipIf(os.name == "nt", "a link to a shell script")
    def test_through_links_and_spaces(self):
        folder = self.work / "a folder"
        folder.mkdir()
        (folder / "first").symlink_to(FLOW[0])
        (folder / "flow").symlink_to("first")
        # Files beside the design never replace Flow's own modules.
        (folder / "json.py").write_text("raise SystemExit(9)\n", encoding="utf-8")
        result = subprocess.run([folder / "flow", "--version"], cwd=folder, capture_output=True, text=True)
        self.assertEqual((result.returncode, result.stdout[:5]), (0, "flow "), result.stderr)

    def test_same_version_everywhere(self):
        version = json.loads((ROOT / "flow-hdl/package.json").read_text(encoding="utf-8"))["version"]
        self.assertEqual(self.ok("--version"), f"flow {version}\n")


if __name__ == "__main__":
    unittest.main()
