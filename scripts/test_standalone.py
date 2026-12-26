"""The compiler works on its own: no web framework, no import cycles, and the same hardware as the editor."""
import ast
import contextlib
import gc
import io
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
BACKEND = ROOT / "flow-build/flowbuild"
sys.path.insert(0, str(BACKEND))
import flow_compiler
from flow_compiler.__main__ import main
from flow_compiler.design_identity import design_revision
from flow_compiler.dsp_graphs import GraphBuilder
from flow_compiler.hardware_faults import HardwareFault
from flow_compiler.version import VERSION
from flow_compiler.signals import fmt, to_old_fields

PROJECT = ROOT / "site/media/frequency_translator.flow"
SHIPPED = [PROJECT, *sorted((ROOT / "flow-hdl/public/coreModules").glob("*.json")),
           *sorted((ROOT / "flow-hdl/public/ip").glob("*.json"))]


def package_imports():
    """Every import of one compiler module by another, also those inside functions."""
    files = {".".join(path.relative_to(BACKEND).with_suffix("").parts).removesuffix(".__init__"): path
             for path in (BACKEND / "flow_compiler").rglob("*.py")}
    graph, outside = {}, set()
    for name, path in files.items():
        found = set()
        package = name if path.name == "__init__.py" else name.rpartition(".")[0]
        for node in ast.walk(ast.parse(path.read_text(encoding="utf-8"))):
            if isinstance(node, ast.Import):
                targets = [alias.name for alias in node.names]
            elif isinstance(node, ast.ImportFrom):
                base = package.split(".")[:len(package.split(".")) - node.level + 1] if node.level else []
                source = ".".join([*base, *([node.module] if node.module else [])])
                targets = [f"{source}.{alias.name}" if f"{source}.{alias.name}" in files else source
                           for alias in node.names]
            else:
                continue
            for target in targets:
                (found if target in files else outside).add(target)
        graph[name] = found
    return graph, outside


class Package(unittest.TestCase):
    def test_no_import_cycles(self):
        graph, _ = package_imports()
        self.assertGreater(len(graph), 30)
        done = set()

        def visit(name, path):
            self.assertNotIn(name, path, " imports ".join([*path, name]))
            if name not in done:
                for target in graph[name]:
                    visit(target, [*path, name])
                done.add(name)

        for name in graph:
            visit(name, [])

    def test_no_dependency_on_the_application(self):
        _, outside = package_imports()
        roots = {name.split(".")[0] for name in outside}
        self.assertEqual(roots - set(sys.stdlib_module_names), {"amaranth", "numpy"})

    def test_runs_without_the_application_installed(self):
        program = """
import json, sys
for name in ("flask", "flask_cors", "app", "flow_client", "cocotb", "requests", "scipy"):
    sys.modules[name] = None
from flow_compiler import compile_design, read_design, simulate_experiment
module = read_design(sys.argv[1])
design = compile_design(module)
run = simulate_experiment({"module": module, "inputs": {"x": [1, 2], "tuning": [0, 0], "phase_offset": [0, 0]}})
print(json.dumps([[f["filename"] for f in design.files], run["clocks"]]))
"""
        with tempfile.TemporaryDirectory() as directory:
            result = subprocess.run([sys.executable, "-c", program, str(PROJECT)], cwd=directory, text=True,
                                    capture_output=True, env={**os.environ, "PYTHONPATH": str(BACKEND)})
        self.assertEqual(result.returncode, 0, result.stderr)
        files, clocks = json.loads(result.stdout)
        self.assertEqual(clocks, 2)
        self.assertEqual(files[:2], ["frequency_translator.py", "frequency_translator.v"])

    def test_versions_agree(self):
        version = json.loads((ROOT / "flow-hdl/package.json").read_text(encoding="utf-8"))["version"]
        self.assertIn(f'\nversion = "{version}"\n', (BACKEND / "pyproject.toml").read_text(encoding="utf-8"))
        self.assertEqual(VERSION, version)


class Documents(unittest.TestCase):
    def test_same_hardware_as_the_editor(self):
        """Read every shipped file here and through the editor's own code, then compare revisions."""
        program = f"""
import {{readFileSync}} from 'node:fs';
import {{getFlowGraphJson}} from '{(ROOT / "flow-hdl/src/lib/ModuleGeneration.ts").as_uri()}';
import {{parseFlowDocument}} from '{(ROOT / "flow-hdl/src/lib/FlowFormat.ts").as_uri()}';
import {{hardwareModule}} from '{(ROOT / "flow-hdl/src/lib/HardwareGraph.ts").as_uri()}';
console.log(JSON.stringify(process.argv.slice(1).map(path => {{
    const {{name, graph, params}} = parseFlowDocument(readFileSync(path, 'utf8')).document;
    return hardwareModule(getFlowGraphJson(name, graph.nodes, graph.edges, params));
}})));"""
        # A design with parameters of its own, one of which nothing uses.
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        document = json.loads(SHIPPED[0].read_text(encoding="utf-8"))
        document["params"] = [{"id": "UNUSED", "name": "UNUSED", "description": "", "value": 3}]
        own = Path(directory.name) / "parameters.json"
        own.write_text(json.dumps(document), encoding="utf-8")
        paths = [*SHIPPED, own]
        editor = json.loads(subprocess.check_output(
            ["node", "--input-type=module", "-e", program, *map(str, paths)], encoding="utf-8"))
        self.assertGreater(len(SHIPPED), 50)
        for path, module in zip(paths, editor, strict=True):
            with self.subTest(path.name):
                revisions = [design_revision(flow_compiler.normalize_and_validate_ir(value)[0])
                             for value in (flow_compiler.read_design(path), module)]
                self.assertEqual(*revisions)

    def test_older_and_unusable_documents(self):
        project = json.loads(PROJECT.read_text(encoding="utf-8"))
        expected = design_revision(flow_compiler.normalize_and_validate_ir(flow_compiler.read_design(PROJECT))[0])
        unversioned = {key: value for key, value in project.items() if key not in ("format", "formatVersion")}
        for document in ({**project, "formatVersion": 1}, unversioned):
            module, diagnostics = flow_compiler.normalize_and_validate_ir(
                flow_compiler.parse_design(json.dumps(document)))
            self.assertEqual(design_revision(module), expected)
            self.assertIn("W_IR_MIGRATED", [item["code"] for item in diagnostics])
        for document in (b"", b"{", b"\xff\xfe\x00", b"[]", b"null", b'{"graph": []}', b'{"graph": {"nodes": []}}',
                         b"[" * 100000,
                         *(json.dumps({**project, **change}) for change in (
                             {"format": "flow-library"}, {"formatVersion": 3}, {"formatVersion": "2"},
                             {"formatVersion": True}, {"format": None}, {"format": ["flow-ir"]}))):
            with self.subTest(document[:40]), self.assertRaises(flow_compiler.DesignFileError):
                flow_compiler.parse_design(document)

    def test_edited_width_wins_over_the_stored_descriptor(self):
        graph = GraphBuilder("edited", "Edited by hand", "x")
        graph.output(graph.node("x", "inPort", [], fmt(16)), "y")
        document = graph.module()
        for node in document["graph"]["nodes"]:  # As an editor before 0.8 saved a port after a manual change.
            for port in node["data"]["inputPorts"] + node["data"]["outputPorts"]:
                port.update(to_old_fields(fmt(18)))
        with self.assertRaises(flow_compiler.IRValidationError) as error:  # Input from a program must be consistent.
            flow_compiler.normalize_and_validate_ir(document)
        self.assertEqual({item.code for item in error.exception.diagnostics}, {"E_SIGNAL_DESCRIPTOR_MISMATCH"})
        module, _ = flow_compiler.normalize_and_validate_ir(flow_compiler.parse_design(json.dumps(document)))
        ports = [port for node in module["graph"]["nodes"]
                 for port in node["data"]["inputPorts"] + node["data"]["outputPorts"]]
        self.assertEqual([port["signal"]["type"]["scalar"]["width"] for port in ports], [18, 18])

    def test_malformed_entries_reach_validation(self):
        graph = json.loads(PROJECT.read_text(encoding="utf-8"))["graph"]
        for nodes, edges in ([None], []), ([{"id": "a"}], []), ([{"id": "a", "data": 3}], []), (graph["nodes"], [7]), \
                ([{"data": {"id": "inPort"}}], []), ([{"id": "a", "data": {"id": "module", "graph": 5}}], []):
            with self.subTest(str(nodes)[:40]), self.assertRaises(flow_compiler.IRValidationError):
                flow_compiler.compile_design(flow_compiler.parse_design(json.dumps({"graph": {"nodes": nodes, "edges": edges}})))


class CommandLine(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.work = Path(directory.name)
        graph = GraphBuilder("scale", "Fixed point delay", "x")
        x = graph.node("x", "inPort", [], fmt(8, 4))
        graph.output(graph.node("d", "delay", [x], fmt(8, 4), params={"delay": 1}), "y")
        self.module = flow_compiler.normalize_and_validate_ir(graph.module())[0]
        self.design = self.save("scale.json", self.module)

    def save(self, name, value):
        path = self.work / name
        path.write_text(value if isinstance(value, str) else json.dumps(value), encoding="utf-8")
        return str(path)

    def run_main(self, *arguments, stdin=b""):
        out, err = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err), \
                mock.patch("sys.stdin", mock.Mock(buffer=io.BytesIO(stdin))):
            try:
                status = main([str(item) for item in arguments])
            except SystemExit as exit:
                status = exit.code
        return status, out.getvalue(), err.getvalue()

    def test_validate(self):
        self.assertEqual(self.run_main("validate", self.design), (0, "The design is valid\n", ""))
        self.assertEqual(self.run_main("validate", "-", stdin=Path(self.design).read_bytes())[0], 0)
        self.module["graph"]["edges"].pop()
        broken = self.save("broken.json", self.module)
        status, out, err = self.run_main("validate", broken)
        self.assertEqual((status, out), (1, ""))
        self.assertRegex(err, r"^error: E_INPUT_UNCONNECTED at \w+: Input port")
        status, out, err = self.run_main("validate", broken, "--json")
        self.assertEqual((status, err), (1, ""))
        report = json.loads(out)
        self.assertIs(report["success"], False)
        self.assertEqual(report["diagnostics"][0]["code"], "E_INPUT_UNCONNECTED")

    def test_design_parameters(self):
        self.module["params"] = [{"id": "LATE", "name": "LATE", "description": "", "value": 5}]
        delay = next(node for node in self.module["graph"]["nodes"] if node["id"] == "d")["data"]["params"][0]
        delay["parameter"] = "LATE"
        design = self.save("own.flow", {**self.module, "format": "flow-project"})
        self.assertEqual(self.run_main("validate", design)[0], 0)
        read = flow_compiler.normalize_and_validate_ir(flow_compiler.read_design(design))[0]
        self.assertEqual(next(node for node in read["graph"]["nodes"] if node["id"] == "d")["data"]["params"][0]["value"], 5)

    def test_analyze(self):
        design = ROOT / "flow-hdl/public/coreModules/boxcar_moving_sum.json"
        status, out, _ = self.run_main("analyze", design)
        self.assertEqual((status, out.splitlines()), (0, ["x -> y: 1 clock, through a stored state",
            "offset: difference: din_1 arrives 8 clocks after din_0, measured from x."]))
        status, out, _ = self.run_main("analyze", design, "--json")
        self.assertEqual((status, json.loads(out)["blocks"][0]["state"]), (0, "offset"))

    def test_build_matches_the_library(self):
        status, out, _ = self.run_main("build", self.design, "-o", self.work / "new/rtl")
        self.assertEqual(status, 0)
        design = flow_compiler.compile_design(self.module)
        self.assertEqual([Path(line).name for line in out.splitlines()], [file["filename"] for file in design.files])
        self.assertEqual((self.work / "new/rtl/scale.v").read_text(encoding="utf-8"),
                         next(file["content"] for file in design.files if file["filename"] == "scale.v"))
        # The generated Python file still converts itself.
        direct = subprocess.run([sys.executable, self.work / "new/rtl/scale.py"], capture_output=True, text=True)
        self.assertEqual(direct.returncode, 0, direct.stderr)
        self.assertIn("endmodule", direct.stdout)

    def test_build_stays_in_its_folder(self):
        files = [{"filename": "../escape.v", "content": ""}]
        design = flow_compiler.CompiledDesign(self.module, [], files)
        with mock.patch("flow_compiler.__main__.compile_design", return_value=design):
            status, _, err = self.run_main("build", self.design, "-o", self.work / "rtl")
        self.assertEqual(status, 1)
        self.assertIn("escape.v", err)
        self.assertFalse((self.work / "escape.v").exists())

    def black_box(self, name, hdl, design="scale"):
        graph = GraphBuilder(design, "Black box", "x")
        x = graph.node("x", "inPort", [], fmt(8))
        for index, (module, content) in enumerate(zip(name, hdl)):
            graph.output(graph.node(f"b{index}", "blackbox", [x], fmt(8), params={
                "module_name": module, "hdl_language": "verilog", "hdl_content": content}), f"y{index}")
        return self.save("box.json", graph.module())

    def test_one_file_per_module(self):
        """No exported module may replace another, also where file names ignore case."""
        source = "module {}(input [7:0] din_0, output [7:0] dout_0); assign dout_0 = din_0; endmodule\n"
        for names, status in ((["scale"], 1), (["SCALE"], 1), (["box", "Box"], 1), (["box", "box"], 0), (["a", "b"], 0)):
            with self.subTest(names):
                output = self.work / "-".join(names)
                got, out, err = self.run_main("build", self.black_box(names, map(source.format, names)), "-o", output)
                self.assertEqual(got, status, err)
                if status:
                    self.assertIn("Rename the design or a black box", err)
                    self.assertFalse(output.exists())
        conflict = self.black_box(["box", "box"], ["module box(); endmodule", "module box(); wire a; endmodule"])
        status, out, err = self.run_main("build", conflict, "-o", self.work / "conflict", "--json")
        self.assertEqual((status, err), (1, ""))
        self.assertIn("different HDL", json.loads(out)["diagnostics"][0]["message"])

    def test_other_verilog_in_the_folder(self):
        self.run_main("build", self.design, "-o", self.work / "rtl")
        self.assertEqual(self.run_main("build", self.design, "-o", self.work / "rtl")[2], "")
        (self.work / "rtl/old.v").write_text("", encoding="utf-8")
        status, _, err = self.run_main("build", self.design, "-o", self.work / "rtl")
        self.assertEqual(status, 0)
        self.assertRegex(err, "^warning: W_OTHER_VERILOG: .* old.v\n$")

    def test_failed_conversion(self):
        with mock.patch("flow_compiler.verilog.convert", side_effect=RuntimeError("no converter")):
            status, out, err = self.run_main("build", self.design, "-o", self.work / "rtl")
        with contextlib.redirect_stderr(io.StringIO()):
            gc.collect()  # Amaranth reports the hardware that was never converted.
        self.assertEqual((status, out), (1, ""))
        self.assertIn("E_VERILOG_CONVERSION: Verilog conversion failed: no converter", err)
        self.assertFalse((self.work / "rtl").exists())

    def test_simulate(self):
        raw = self.save("raw.json", {"x": [16, -128, 127]})
        status, out, err = self.run_main("simulate", self.design, "--inputs", raw)
        self.assertEqual((status, err), (0, ""))
        result = json.loads(out)
        self.assertEqual({c["name"]: result["signals"][c["physical"][0]["name"]] for c in result["channels"]},
                         {"x": ["16", "-128", "127"], "y": ["16", "-128", "127"]})
        real = self.save("real.json", {"x": [1.5, -0.25]})
        status, _, _ = self.run_main("simulate", self.design, "--inputs", real, "--units", "signal", "--reset", 1,
                                     "--internal", "--vcd", self.work / "a.vcd", "-o", self.work / "a.json")
        self.assertEqual(status, 0)
        result = json.loads((self.work / "a.json").read_text(encoding="utf-8"))
        self.assertEqual(result["signals"]["y"], ["0", "-4"])
        self.assertEqual(result["controls"]["reset"], [True, False])
        self.assertIn("internal", {channel["role"] for channel in result["channels"]})
        self.assertIn("$enddefinitions", (self.work / "a.vcd").read_text(encoding="utf-8"))
        self.assertNotIn("vcd", result)

    def test_simulate_errors(self):
        for inputs, status, message in (({"x": [999]}, 1, "outside"), ({"z": [1]}, 1, "Missing input"),
                                        ({"x": []}, 1, "nonempty"), ([1], 1, "must be an object"), ("{", 2, "Not a JSON")):
            with self.subTest(str(inputs)):
                got, out, err = self.run_main("simulate", self.design, "--inputs", self.save("in.json", inputs))
                self.assertEqual((got, out), (status, ""))
                self.assertRegex(err, "^error: .*" + message)
        with mock.patch("flow_compiler.__main__.simulate_experiment", side_effect=HardwareFault([{
                "code": "E_RAM_WRITE_COLLISION", "severity": "error", "message": "m", "node_path": ["a"]}])):
            status, _, err = self.run_main("simulate", self.design)
        self.assertEqual(status, 1)
        self.assertIn("E_RAM_WRITE_COLLISION at a", err)

    def test_usage_errors(self):
        for arguments in ([], ["compile", self.design], ["build", self.design], ["validate", self.work / "none.flow"],
                          ["validate", self.work], ["validate", self.save("text.flow", "hello")],
                          ["simulate", "-", "--inputs", "-"], ["simulate", self.design, "--units", "volts"],
                          ["build", self.design, "-o", self.design], ["simulate", self.design, "--reset", "-2"],
                          ["simulate", self.design, "--clocks", 1, "-o", self.work / "none/a.json"],
                          ["simulate", self.design, "--vcd", self.work / "a", "-o", self.work / "a"]):
            with self.subTest(arguments):
                status, out, err = self.run_main(*arguments)
                self.assertEqual((status, out), (2, ""))
                self.assertIn("error:", err)

    def test_usage_errors_as_json(self):
        for path in (self.work / "none.flow", self.save("text.flow", "hello")):
            status, out, err = self.run_main("validate", path, "--json")
            self.assertEqual((status, err), (2, ""))
            report = json.loads(out)
            self.assertIs(report["success"], False)
            self.assertIn(path if isinstance(path, str) else path.name, report["diagnostics"][0]["message"])


if __name__ == "__main__":
    unittest.main()
