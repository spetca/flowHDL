"""flow add, connect, set and the other edits: the same graphs as the editor makes, and no wrong hardware."""
import json
import os
from pathlib import Path
import random
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "flow-build/flowbuild"))
from test_type_rules import random_graph
from flow_cli.editing.formats import format_text, parse_format
from flow_cli.editing.library import block_library
from flow_cli.editing.project import EditError, Project, new_project
from flow_cli.editing.propagation import bound, connected, edited, is_pinned, rebuilt_ports
from flow_compiler.block_contracts import get_block_contract_catalog
from flow_compiler.design_file import design_from_document
from flow_compiler.ir_schema import normalize_and_validate_ir
from flow_compiler.signals import from_old_fields, port_format, to_old_fields

SHIPPED = [*sorted((ROOT / "flow-hdl/public/coreModules").glob("*.json")), *sorted((ROOT / "flow-hdl/public/ip").glob("*.json"))]


def ports_of(graph, path=()):
    """Every port of a graph and its type."""
    found = {}
    for node in graph["nodes"]:
        data = node["data"]
        for side in ("inputPorts", "outputPorts"):
            found[(*path, node["id"], side)] = [(port["id"], port_format(port)) for port in data[side]]
        if data.get("graph"):
            found.update(ports_of(data["graph"], (*path, node["id"])))
    return found


def unlinked(graph):
    """Every subsystem becomes an editable copy."""
    for node in graph["nodes"]:
        node["data"].pop("libraryLink", None)
        if node["data"].get("graph"):
            unlinked(node["data"]["graph"])


def ends(graph):
    return {tuple(edge[key] for key in ("source", "sourceHandle", "target", "targetHandle")) for edge in graph["edges"]}


def editor(script, cases):
    return json.loads(subprocess.run(["node", ROOT / "scripts" / script], input=json.dumps(cases), check=True,
                                     encoding="utf-8", stdout=subprocess.PIPE).stdout)


def changed(port, fields):
    """The editor's withFormat."""
    return {**port, "signal": from_old_fields({**to_old_fields(port_format(port)), **fields})}


class SameAsTheEditor(unittest.TestCase):
    maxDiff = None

    def test_random_graphs(self):
        rng = random.Random(1010)
        cases = [random_graph(rng) for _ in range(400)]
        for index, (case, expected) in enumerate(zip(cases, editor("type_cases.mjs", {"rules": [], "graphs": cases})["graphs"], strict=True)):
            with self.subTest(index):
                nodes, edges = [], []
                for block in case["blocks"]:
                    data = json.loads(json.dumps(block_library()["blocks"][block["kind"]]["template"]))
                    params = [{**item, "value": block["params"].get(item["id"], item["value"])} for item in data["params"]]
                    nodes.append({"id": block["id"], "data": {**data, "name": block["id"], "params": params, **rebuilt_ports(data, params)}})
                for source, output, target, handle in case["wires"]:
                    port = next(node for node in nodes if node["id"] == source)["data"]["outputPorts"][output]["id"]
                    wire = {"source": source, "sourceHandle": port, "target": target, "targetHandle": handle}
                    nodes, edges = connected(nodes, edges, wire), [*edges, wire]
                for name, fields, *kind in case["edits"]:
                    data = next(node for node in nodes if node["id"] == name)["data"]
                    if kind:
                        patch = {"params": [{**item, "value": fields.get(item["id"], item["value"])} for item in data["params"]]}
                    else:
                        patch = {"outputPorts": [changed(port, fields) for port in data["outputPorts"]]}
                    nodes = edited(nodes, edges, name, patch)
                self.assertEqual(ports_of({"nodes": nodes}), ports_of(expected["graph"]), json.dumps(case))

    def test_edits_of_shipped_designs(self):
        """Change the type or a parameter of any block that can change, at every level."""
        rng, cases = random.Random(7), []
        for path in SHIPPED:
            document = json.loads(path.read_bytes())
            unlinked(document["graph"])
            places = []

            def visit(graph, level):
                for node in graph["nodes"]:
                    data = node["data"]
                    if data.get("graph"):
                        visit(data["graph"], (*level, node["id"]))
                    elif data["id"] in ("inPort", "delay", "gain", "constant", "bitShiftLeft", "adder", "muxN", "bitConcat"):
                        places.append((level, node))
            visit(document["graph"], ())
            for level, node in rng.sample(places, min(6, len(places))):
                data, params, counts = node["data"], None, {"gain": "gain", "muxN": "numInputs", "bitConcat": "numInputs"}
                if data["id"] in counts:
                    params = {counts[data["id"]]: rng.randint(2, 6)}
                cases.append({"name": path.name, "document": json.dumps(document), "level": level, "block": node["id"], "params": params,
                              "format": None if params else {"widthValue": rng.randint(2, 30), "signed": rng.random() < 0.5}})
        nested = 0
        for case, expected in zip(cases, editor("edit_cases.mjs", cases), strict=True):
            with self.subTest({key: value for key, value in case.items() if key != "document"}):
                project = Project(json.loads(case["document"]))
                level = tuple(case["level"])
                graph = project.level(level)
                data = next(node["data"] for node in graph["nodes"] if node["id"] == case["block"])
                if case["params"]:
                    params = [{**item, "value": case["params"].get(item["id"], item["value"])} for item in data["params"]]
                    patch = {"params": params, **rebuilt_ports(data, params)}
                else:
                    patch = {"outputPorts": [changed(port, case["format"]) if index == 0 else port
                                             for index, port in enumerate(data["outputPorts"])]}
                project._commit(level, edited(graph["nodes"], graph["edges"], case["block"], patch), graph["edges"], check=False)
                self.assertEqual(ports_of(project.graph), ports_of(expected))
                self.assertEqual(ends(project.graph), ends(expected))
                nested += bool(level)
        self.assertGreater(nested, 50)

    def test_reads_every_shipped_design_unchanged(self):
        for path in SHIPPED:
            with self.subTest(path.name):
                project = Project.read(path)
                expected = normalize_and_validate_ir(design_from_document(json.loads(path.read_bytes())))[0]
                self.assertEqual(ports_of(project.graph), ports_of(expected["graph"]))
                self.assertEqual(project.problems()[0], [])
                nodes, edges = bound(project.graph["nodes"], project.graph["edges"], project.document.get("params") or [])
                self.assertEqual((nodes, edges), (project.graph["nodes"], project.graph["edges"]))


class Edits(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.work = Path(directory.name)
        self.path = self.work / "design.flow"
        self.path.write_text(json.dumps(new_project("design")), encoding="utf-8")

    def project(self, *steps):
        project = Project.read(self.path)
        for step, *arguments in steps:
            getattr(project, step)(*arguments)
        return project

    def refused(self, project, pattern, step, *arguments):
        before = json.dumps(project.document)
        with self.assertRaisesRegex(EditError, pattern):
            getattr(project, step)(*arguments)
        self.assertEqual(json.dumps(project.document), before)

    def output(self, project, name):
        return format_text(port_format(project.node(project.find(name))["data"]["outputPorts"][0]))

    def test_every_block_can_be_added(self):
        for kind, entry in block_library()["blocks"].items():
            with self.subTest(kind):
                project = self.project()
                if entry["inLibrary"]:
                    project.add(kind)
                    project.save()
                    self.assertEqual({item.code for item in Project.read(self.path).problems()[0]} - {"E_INPUT_UNCONNECTED"}, set())

    def test_a_design_from_nothing(self):
        project = self.project(("add", "inPort", "x", {}, "s16.15"), ("add", "gain", "scale", {"gain": "4"}), ("add", "delay", None, {"delay": "2"}),
                               ("add", "outPort", "y"), ("connect", "x", "scale"), ("connect", "scale", "delay"), ("connect", "delay", "y"))
        project.save()
        module = normalize_and_validate_ir(design_from_document(json.loads(self.path.read_bytes())))[0]
        self.assertEqual(len(module["graph"]["edges"]), 3)
        self.assertEqual(self.output(project, "x"), "s16.15")
        self.assertRegex(self.output(project, "delay"), r"^s\d+\.15$")
        self.assertEqual(project.open_inputs(), [])
        # The editor reads it back as the same hardware.
        program = f"""
import {{readFileSync}} from 'node:fs';
import {{parseFlowDocument}} from '{(ROOT / "flow-hdl/src/lib/FlowFormat.ts").as_uri()}';
console.log(JSON.stringify(parseFlowDocument(readFileSync(process.argv[1], 'utf8')).document.graph));"""
        graph = json.loads(subprocess.check_output(["node", "--input-type=module", "-e", program, str(self.path)], encoding="utf-8"))
        self.assertEqual(ports_of(graph), ports_of(project.graph))

    def test_blocks_do_not_overlap(self):
        project = self.project(*[("add", kind) for kind in ("inPort", "inPort", "adder", "gain", "outPort", "delay")])
        project.add("negate", None, None, None, "adder")
        places = [node["position"] for node in project.graph["nodes"]]
        for index, a in enumerate(places):
            for b in places[:index]:
                self.assertTrue(abs(a["x"] - b["x"]) >= 200 or abs(a["y"] - b["y"]) >= 120, (a, b))

    def test_wrong_wiring_is_refused(self):
        project = self.project(("add", "inPort", "x"), ("add", "inPort", "c", {}, "cs8"), ("add", "outPort", "y"), ("add", "adder", "sum"),
                               ("add", "muxN", "pick", {"numInputs": "3"}), ("add", "compare", "less"), ("connect", "x", "y"))
        self.refused(project, "already driven by x", "connect", "c", "y")
        self.refused(project, "already driven by x$", "connect", "x", "y")
        self.refused(project, "Control input 'sel' must be real unsigned", "connect", "x", "pick.sel")
        self.refused(project, "has several inputs. Choose one, for example sum.din_0", "connect", "x", "sum")
        self.refused(project, "has no input 'din_7'. It has din_0, din_1", "connect", "x", "sum.din_7")
        self.refused(project, "'y' has no outputs", "connect", "y", "sum.din_0")
        self.refused(project, "There is no block 'z'", "connect", "z", "y")
        self.refused(project, "no wire from c to y", "disconnect", "c", "y")
        self.refused(project, "real integer or fixed-point", "connect", "c", "less.din_0")

    def test_a_name_with_two_meanings_is_refused(self):
        """The editor allows a point or a slash in a name. Then a name can also read as a port or as a path."""
        project = self.project(("add", "inPort", "x"), ("add", "adder", "sum"), ("add", "delay", "late"), ("add", "delay", "twin"))
        for step in (("add", "delay", "sum.din_0"), ("set", "late", {}, None, "a.b"), ("add", "delay", "@late")):
            self.refused(project, "cannot contain", *step)
        project.node(("late",))["data"]["name"] = "sum.din_0"
        self.refused(project, "can mean @late .* or @sum.din_0 .*Write the one", "connect", "x", "sum.din_0")
        project.connect("x", "@sum.din_0")
        self.assertEqual(ends(project.graph), {("x", "dout_0", "sum", "din_0")})
        project.connect("x", "@late")
        self.assertIn(("x", "dout_0", "late", "din_0"), ends(project.graph))
        self.refused(project, "can mean", "set", "sum.din_0", {"delay": "3"})
        project.node(("twin",))["data"]["name"] = "sum"  # Two blocks with one name.
        self.refused(project, "can mean @sum .* or @twin", "set", "sum", {"delay": "3"})
        self.refused(project, "can mean", "remove", "sum")
        project.remove("@twin")
        # A name that a block had before leads nowhere, although it is still the block's ID.
        project.set("x", {}, None, "input")
        self.refused(project, "There is no block 'x'", "connect", "x", "sum.din_1")
        project, name = self.subsystem()
        project.node(project.find(name))["data"]["graph"]["nodes"][0]["data"]["name"] = "inner"
        project.graph["nodes"].append({**project.graph["nodes"][0], "id": "other",
                                       "data": {**project.graph["nodes"][0]["data"], "name": f"{name}/inner"}})
        self.refused(project, "can mean", "remove", f"{name}/inner")

    def test_swapped_port_names_of_a_subsystem(self):
        """The IDs of the ports stay when their names change, so an ID can be the name of another port."""
        project, name = self.subsystem()
        for port in ("p", "q"):
            project.add("inPort", f"{name}/{port}", {}, "u3")
        data = project.node(project.find(name))["data"]
        first, second = data["inputPorts"][-2:]
        first["id"], second["id"] = "q", "p"
        project.add("inPort", "feed", {}, "u3")
        project.connect("feed", f"{name}.p")
        self.assertIn(("feed", "dout_0", project.find(name)[0], "q"), ends(project.graph))
        self.assertIn(("feed", f"{name}.p"), project._all_wires().values())

    def test_loops(self):
        project = self.project(("add", "inPort", "x"), ("add", "adder", "sum"), ("add", "delay", "z"), ("connect", "x", "sum.din_0"),
                               ("connect", "sum", "z"))
        self.refused(project, "adds bits on every round. Put a quantize block", "connect", "z", "sum.din_1")
        project = self.project(("add", "inPort", "x"), ("add", "gain", "a"), ("add", "gain", "b"), ("add", "logicalNot", "n"), ("add", "logicalNot", "m"),
                               ("connect", "n", "m"))
        self.refused(project, "(?i)combinational|loop|cycle", "connect", "m", "n")

    def test_types_follow(self):
        project = self.project(("add", "inPort", "x"), ("add", "negate", "neg"), ("add", "outPort", "y"), ("connect", "x", "neg"), ("connect", "neg", "y"))
        _, changes = project.set("x", {}, "s13.8")
        self.assertEqual({item["port"]: item["to"] for item in changes.types}, {"x": "s13.8", "neg": "s14.8", "y": "s14.8"})
        self.refused(project, "is a port. Only --type", "set", "x.dout_0", {"a": "1"})
        with self.assertRaisesRegex(ValueError, "'bogus' is not a signal type"):
            project.set("x", {}, "bogus")

    def test_parameters(self):
        project = self.project(("add", "muxN", "pick", {"numInputs": "4"}), ("add", "inPort", "x"), ("connect", "x", "pick.din_3"),
                               ("add", "quantize", "q"))
        _, changes = project.set("pick", {"numInputs": "2"})
        self.assertEqual(changes.removed_wires, [("x", "pick.din_3")])
        for values, pattern in (({"numInputs": "two"}, "must be an integer"), ({"numInputs": "99"}, "numInputs"), ({"size": "2"}, "It has numInputs")):
            self.refused(project, pattern, "set", "pick", values)
        self.refused(project, "one of", "set", "q", {name: "no" for name, spec in
            get_block_contract_catalog()["blocks"]["quantize"]["parameters"].items() if spec["type"] == "enum"})

    def test_parameters_work_the_same_in_add_and_set(self):
        """Set every number to its limits on a block without wires. A library type is no reason to refuse one."""
        for kind, entry in block_library()["blocks"].items():
            if not entry["inLibrary"]:
                continue
            for name, spec in get_block_contract_catalog()["blocks"][kind]["parameters"].items():
                values = [spec.get("minimum", 1), min(spec.get("maximum", 20), 20)] if spec["type"] == "integer" else \
                    ["true", "false"] if spec["type"] == "boolean" else spec.get("allowed", [])
                for value in values:
                    with self.subTest(kind=kind, name=name, value=value):
                        added, changed_ = self.project(), self.project(("add", kind, "b"))
                        try:
                            added.add(kind, "b", {name: str(value)})
                        except EditError as error:
                            with self.assertRaises(EditError):
                                changed_.set("b", {name: str(value)})
                            self.assertIn((kind, name), {("bitSlice", "lo"), ("bitSlice", "hi")}, error)  # hi below lo
                            continue
                        changed_.set("b", {name: str(value)})
                        self.assertEqual(ports_of(added.graph), ports_of(changed_.graph))
        project = self.project(("add", "bitSlice", "s", {"hi": "31", "lo": "16"}), ("add", "inPort", "x", {}, "u32"), ("connect", "x", "s"))
        self.assertEqual(self.output(project, "s"), "u16")

    def test_a_table_of_any_size(self):
        project = self.project(("add", "inPort", "addr", {}, "u3"), ("add", "rom", "tab"))
        self.refused(project, "ROM address|addr is u3", "connect", "addr", "tab")
        project.set("tab", {"words": "1,2,3,4,5,6,7,8"})
        project.connect("addr", "tab")
        self.assertEqual(project.problems()[0], [])

    def test_names(self):
        project = self.project(("add", "gain", "a"), ("add", "gain"), ("add", "gain"))
        self.assertEqual([node["data"]["name"] for node in project.graph["nodes"]], ["a", "gain", "gain_1"])
        self.refused(project, "already used", "add", "delay", "a")
        self.refused(project, "already used", "set", "gain", {}, None, "a")
        self.refused(project, "Did you mean gain", "add", "Gain")
        self.refused(project, "needs a name", "add", "gain", " ")
        project.set("a", {}, None, "first stage")
        self.assertEqual(project.find("first stage"), ("a",))

    def test_repair_of_a_broken_design(self):
        """A design with an error stays editable, or nobody could repair it here."""
        project = self.project(("add", "inPort", "x"), ("add", "outPort", "y"), ("add", "delay", "z"), ("connect", "x", "z"), ("connect", "z", "y"))
        port = project.node(project.find("y"))["data"]["inputPorts"][0]
        port["signal"]["type"]["scalar"]["width"] = 5
        self.assertEqual([item.code for item in project.problems()[0]], ["E_EDGE_SIGNAL_MISMATCH"])
        project.add("inPort", "other")
        project.disconnect("z", "y")
        project.connect("z", "y")
        self.assertEqual(project.problems()[0], [])

    def subsystem(self):
        """The shipped complex FIR has subsystems of its own that may change."""
        for path in SHIPPED:
            project = Project.read(path)
            for node in project.graph["nodes"]:
                data = node["data"]
                if data.get("graph") and not is_pinned(data):
                    return project, data["name"]
        self.fail("No shipped design has an editable subsystem")

    def test_inside_a_subsystem(self):
        project, name = self.subsystem()
        ids = project.find(name)
        before = len(project.node(ids)["data"]["inputPorts"])
        project.add("inPort", f"{name}/extra", {}, "u3")
        project.add("terminate", f"{name}/unused")
        project.connect(f"{name}/extra", f"{name}/unused")
        self.assertEqual(len(project.node(ids)["data"]["inputPorts"]), before + 1)
        self.assertEqual(project.open_inputs(), [f"{name}.extra"])
        project.add("inPort", "feed", {}, "u3")
        project.connect("feed", f"{name}.extra")
        self.assertEqual(project.problems()[0], [])
        self.refused(project, "different graphs", "connect", "feed", f"{name}/unused")
        # Removing the port inside also removes the wire outside.
        _, changes = project.remove(f"{name}/extra")
        self.assertIn(("feed", f"{name}.extra"), changes.removed_wires)
        self.assertEqual(len(project.node(ids)["data"]["inputPorts"]), before)

    def test_linked_modules_do_not_change(self):
        project = Project.read(ROOT / "site/media/frequency_translator.flow")
        for step in (("set", "nco/pipeline_valid", {"delay": "4"}), ("add", "gain", "nco/g"), ("remove", "nco/phase"),
                     ("disconnect", "nco/tuning", "nco/phase.din_0")):
            self.refused(project, "linked to the library module flow.nco", *step)
        project.remove("nco")
        self.assertIn("mixer.din_1", project.open_inputs())

    def test_a_design_parameter(self):
        project = self.project(("add", "inPort", "x"), ("add", "gain", "g"), ("connect", "x", "g"))
        project.document["params"] = [{"id": "K", "name": "K", "description": "", "value": 2}]
        project.node(project.find("g"))["data"]["params"][0]["parameter"] = "K"
        project.set(".", {"K": "100"})
        self.assertEqual(project.node(project.find("g"))["data"]["params"][0]["value"], 100)
        project.set(".", {"K": "3"})
        with self.assertRaisesRegex(EditError, "gain|K"):  # The gain needs a whole number. K itself does not.
            project.set(".", {"K": "0.5"})
        self.refused(project, "takes its value from the parameter 'K'", "set", "g", {"gain": "3"})

    def test_the_file(self):
        original = self.path.read_bytes()
        project = self.project(("add", "gain"))
        self.path.write_bytes(original + b"\n")  # An editor saves at the same time.
        with self.assertRaisesRegex(EditError, "changed during this edit"):
            project.save()
        self.assertEqual(self.path.read_bytes(), original + b"\n")
        self.assertEqual([path.name for path in self.work.iterdir()], ["design.flow"])

    def test_commands_at_the_same_time(self):
        command = [sys.executable, "-m", "flow_cli", "add", str(self.path), "gain"]
        environment = {**os.environ, "PYTHONPATH": str(ROOT / "flow-build/flowbuild")}
        running = [subprocess.Popen(command, env=environment, stdout=subprocess.DEVNULL) for _ in range(6)]
        self.assertEqual([process.wait() for process in running], [0] * 6)
        self.assertEqual(len(Project.read(self.path).graph["nodes"]), 6)


class Formats(unittest.TestCase):
    def test_round_trip(self):
        for text in ("s16", "u8", "s16.15", "u8.8", "cs8", "cs16.15x4", "s5.6", "s9.-2", "s16.0", "s1x2"):
            self.assertEqual(format_text(parse_format(text)), text)
        for text in ("", "16", "s0", "x16", "s16x0", "s16.", "s99999", "sQ1.15"):
            with self.assertRaises(ValueError, msg=text):
                parse_format(text)


if __name__ == "__main__":
    unittest.main()
