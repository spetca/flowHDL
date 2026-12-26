"""The flow command as an agent uses it: every command, its JSON and its exit status. Add --rtl to replay in Icarus."""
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
GUIDE = (ROOT / "AGENTS.md").read_text(encoding="utf-8")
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
        """The design that AGENTS.md builds."""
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
        (self.work / "runs/single/mine.txt").write_text("keep", encoding="utf-8")
        self.ok("test", design, "--script", single, "-o", "runs", status=2)
        self.assertTrue((self.work / "runs/single/mine.txt").exists())

    def test_saved_script_and_its_folder(self):
        design = self.scaler()
        script = self.script("sim.simulate({'x': [1]})\n")
        self.ok("test", design, "--script", script, "--save", "check", "--workers", "0", status=2)
        self.assertEqual(self.json("show", design)["tests"], [])  # A command that could not run stores nothing.
        self.ok("test", design, "--script", script, "--save", "check", "-o", "runs")
        self.ok("test", design, "-o", "runs")
        self.ok("test", design, "--script", script, "--save", "check!")
        report = self.json("test", design, "-o", "more")
        self.assertEqual(sorted(path.name for path in (self.work / "more").iterdir()), ["check", "check_"])
        (self.work / "more/check/other").write_text("keep", encoding="utf-8")
        self.assertIn("Choose another folder", self.ok("test", design, "-o", "more", status=2))
        self.assertEqual(report["passed"], 2)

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
