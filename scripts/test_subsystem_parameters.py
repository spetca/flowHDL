"""Subsystem parameters: each instance has its own values, and instances with equal hardware share one module."""
from copy import deepcopy
import json
from pathlib import Path
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "flow-build/flowbuild"))
from app import internal_client  # noqa: F401  The application loads first, as in production.
from flow_runtime.cosim import cosimulate
from flow_compiler.design_identity import design_revision
from flow_compiler.dsp_graphs import GraphBuilder
from flow_compiler.experiments import describe_channels
from flow_compiler.ir_schema import IRValidationError, normalize_and_validate_ir
from flow_compiler.signals import fmt
from flow_compiler.simulation import simulate_batch
from flow_compiler.verilog import VerilogConversionError, generate_files, share_identical_modules

WORD = fmt(16)
RTL = "--rtl" in sys.argv


def uses(name):
    return {"value": 1, "parameter": name}


def parameters(**values):
    return [{"id": name, "name": name, "description": "", **(value if isinstance(value, dict) else {"value": value})}
            for name, value in values.items()]


def subsystem(name, graph, params):
    """An instance of a graph with one input x and one output y."""
    port = {"signal": graph.nodes[0]["data"]["outputPorts"][0]["signal"]}
    return {"id": name, "type": "defaultNode", "position": {"x": 0, "y": 0}, "data": {
        "id": "module", "name": name, "type": "defaultNode", "description": "", "icon": "", "params": params,
        "inputPorts": [{**port, "id": "x", "name": "x", "boundaryRef": {"nodeId": "x", "portId": "dout_0"}}],
        "outputPorts": [{**port, "id": "y", "name": "y", "boundaryRef": {"nodeId": "y", "portId": "din_0"}}],
        "graph": deepcopy({"nodes": graph.nodes, "edges": graph.edges})}}


def around(*instances):
    """A design where every instance reads x and drives an output of its own."""
    graph = GraphBuilder("instances", "", "")
    graph.node("x", "inPort", [], WORD)
    for item in instances:
        graph.nodes.append(item)
        graph.edges.append({"id": "to_" + item["id"], "source": "x", "sourceHandle": "dout_0",
                            "target": item["id"], "targetHandle": "x"})
        graph.output((item["id"], "y", WORD), "y_" + item["id"])
    return graph


def scale(gain=uses("SCALE"), delay=uses("DELAY")):
    """x times SCALE, DELAY clocks later."""
    graph = GraphBuilder("scale", "", "")
    x = graph.node("x", "inPort", [], WORD)
    product = graph.node("product", "gain", [x], WORD, params={"gain": 1})
    late = graph.node("late", "delay", [product], WORD, params={
        "delay": 1, "initialValue": 0, "useClockEnable": False, "useLocalReset": False})
    for node, name, value in ((1, "gain", gain), (2, "delay", delay)):
        for param in graph.nodes[node]["data"]["params"]:
            if param["id"] == name:
                param.update(value if isinstance(value, dict) else {"value": value})
    graph.output(late, "y")
    return graph


def nested(params):
    """A subsystem that hands its own FACTOR to the one inside it."""
    middle = GraphBuilder("middle", "", "")
    middle.node("x", "inPort", [], WORD)
    middle.nodes.append(subsystem("inner", scale(), params))
    middle.edges.append({"id": "in", "source": "x", "sourceHandle": "dout_0", "target": "inner", "targetHandle": "x"})
    middle.output(("inner", "y", WORD), "y")
    return middle


def design():
    return around(
        subsystem("a", scale(), parameters(SCALE=3, DELAY=1)),
        subsystem("b", scale(), parameters(SCALE=-5, DELAY=2)),
        subsystem("c", scale(), parameters(SCALE=3, DELAY=1)),
        subsystem("deep", nested(parameters(SCALE=uses("FACTOR"), DELAY=4)), parameters(FACTOR=7)),
    ).module()


def simulate(module, samples):
    signals = simulate_batch({"module": module, "inputs": {"x": samples}, "clocks": len(samples)})["signals"]
    return {name: [int(value) for value in row] for name, row in signals.items()}


def problems(module):
    try:
        normalize_and_validate_ir(module)
    except IRValidationError as error:
        return [(item.code, item.node_path) for item in error.diagnostics if item.severity == "error"]
    return []


class SubsystemParameters(unittest.TestCase):
    def test_every_instance_computes_with_its_own_values(self):
        samples = [1, 2, -3, 100, 0, 7, 0, 0]
        signals = simulate(design(), samples)
        for name, factor, delay in (("a", 3, 1), ("b", -5, 2), ("c", 3, 1), ("deep", 7, 4)):
            # The simulator samples after the edge, so one clock of delay is already visible.
            expected = [0] * (delay - 1) + [factor * value for value in samples]
            actual = [value if value < 1 << 15 else value - (1 << 16) for value in signals["y_" + name]]
            self.assertEqual(actual, expected[:len(samples)], name)

    def test_a_parameter_makes_the_same_hardware_as_its_value(self):
        written = around(subsystem("a", scale(3, 1), []), subsystem("b", scale(-5, 2), []), subsystem("c", scale(3, 1), []),
                         subsystem("deep", nested([]), [])).module()
        inner = written["graph"]["nodes"]
        deep = next(node for node in inner if node["id"] == "deep")["data"]["graph"]["nodes"]
        deep[1]["data"]["graph"] = {"nodes": scale(7, 4).nodes, "edges": scale(7, 4).edges}
        files = [[(file["filename"], file["content"]) for file in generate_files(normalize_and_validate_ir(item)[0])]
                 for item in (design(), written)]
        self.assertEqual(files[0], files[1])

    def test_the_value_beside_a_name_is_only_a_copy(self):
        stale = design()
        normal, _ = normalize_and_validate_ir(stale)
        again, _ = normalize_and_validate_ir(normal)
        self.assertEqual(design_revision(normal), design_revision(again))
        gain = normal["graph"]["nodes"][1]["data"]["graph"]["nodes"][1]["data"]["params"][0]
        self.assertEqual((gain["parameter"], gain["value"]), ("SCALE", 3))
        self.assertEqual(stale["graph"]["nodes"][1]["data"]["graph"]["nodes"][1]["data"]["params"][0]["value"], 1)

    def test_the_design_itself_has_parameters(self):
        module = {**scale().module(), "params": parameters(SCALE=9, DELAY=1)}
        self.assertEqual(simulate(module, [2, 0])["y"][0], 18)

    def test_a_name_reaches_only_the_blocks_directly_inside(self):
        module = around(subsystem("deep", nested([]), parameters(SCALE=3, DELAY=1))).module()
        self.assertEqual(problems(module), [("E_SUBSYSTEM_PARAMETER_UNKNOWN", ("deep", "inner", "product")),
                                            ("E_SUBSYSTEM_PARAMETER_UNKNOWN", ("deep", "inner", "late"))])

    def test_a_block_checks_the_value_it_gets(self):
        module = around(subsystem("a", scale(), parameters(SCALE=3, DELAY=-1))).module()
        self.assertEqual(problems(module), [("E_BLOCK_PARAMETER_RANGE", ("a", "late"))])
        module = around(subsystem("a", scale(), parameters(SCALE="three", DELAY=1))).module()
        self.assertEqual(problems(module), [("E_BLOCK_PARAMETER_TYPE", ("a", "product"))])

    def test_malformed_declarations_are_reported(self):
        for extra, code in (
            ({"id": "SCALE", "value": 1}, "E_SUBSYSTEM_PARAMETER_INVALID"),
            ({"id": "2X", "value": 1}, "E_SUBSYSTEM_PARAMETER_INVALID"),
            ({"value": 1}, "E_SUBSYSTEM_PARAMETER_INVALID"),
            (3, "E_SUBSYSTEM_PARAMETER_INVALID"),
            ({"id": "LIST", "value": [1]}, "E_SUBSYSTEM_PARAMETER_INVALID"),
            ({"id": "WIDE", "value": float("nan")}, "E_SUBSYSTEM_PARAMETER_INVALID"),
            ({"id": "WIDE", "value": 1, "min": "0"}, "E_SUBSYSTEM_PARAMETER_INVALID"),
            ({"id": "WIDE", "value": 9, "max": 8}, "E_SUBSYSTEM_PARAMETER_RANGE"),
            ({"id": "WIDE", "value": "9", "max": 8}, "E_SUBSYSTEM_PARAMETER_RANGE"),
        ):
            with self.subTest(extra=extra):
                module = around(subsystem("a", scale(), [*parameters(SCALE=3, DELAY=1), extra])).module()
                self.assertEqual(problems(module), [(code, ("a",))])
        self.assertEqual(problems(around(subsystem("a", scale(3, 1), None)).module()), [])
        for params in ("SCALE", {"SCALE": 3}):
            module = around(subsystem("a", scale(3, 1), params)).module()
            self.assertEqual(problems(module), [("E_SUBSYSTEM_PARAMETER_INVALID", ("a",))])
        module = around(subsystem("a", scale(uses(["SCALE"]), 1), parameters(SCALE=3))).module()
        self.assertEqual(problems(module), [("E_SUBSYSTEM_PARAMETER_UNKNOWN", ("a", "product"))])

    def test_equal_instances_share_a_module(self):
        files = [file for file in generate_files(normalize_and_validate_ir(design())[0]) if file["filename"].endswith(".v")]
        # The top, a (which c shares), b, deep and the scale inside it.
        self.assertEqual(len(files), 5)
        shared = [file for file in files if {tuple(entry["path"][:1]) for entry in file["trace"]} == {("a",), ("c",)}]
        self.assertEqual(len(shared), 1)
        lines = shared[0]["content"].splitlines()
        self.assertTrue(all(entry["line"] <= len(lines) for entry in shared[0]["trace"]))
        # Every line that belongs to a block of a belongs to the same block of c.
        found = {name: {(entry["line"], entry["kind"], *entry["path"][1:]) for entry in shared[0]["trace"] if entry["path"][0] == name}
                 for name in "ac"}
        self.assertEqual(found["a"], found["c"])
        top = next(file for file in files if file["filename"] == "instances.v")["content"]
        self.assertEqual(top.count(f" {shared[0]['filename'][:-2]} "), 2)

    def test_sharing_reaches_the_parents_of_shared_modules(self):
        module = around(*(subsystem(name, nested(parameters(SCALE=uses("FACTOR"), DELAY=4)), parameters(FACTOR=7))
                          for name in "abcd")).module()
        files = generate_files(normalize_and_validate_ir(module)[0])
        self.assertEqual(sum(file["filename"].endswith(".v") for file in files), 3)
        different = around(*(subsystem(name, nested(parameters(SCALE=uses("FACTOR"), DELAY=4)), parameters(FACTOR=index))
                             for index, name in enumerate("abcd", 2))).module()
        files = generate_files(normalize_and_validate_ir(different)[0])
        self.assertEqual(sum(file["filename"].endswith(".v") for file in files), 9)

    def test_only_generated_numbers_may_differ(self):
        def share(first, second):
            return len(share_identical_modules([{"filename": f"{name}.v", "content": text.replace("NAME", name), "trace": []}
                                                for name, text in (("a", first), ("b", second))])) == 1

        text = "module NAME (x, y);\n  wire \\t$1 ;\n  wire \\t$2 ;\n  assign \\t$1  = x;\n  assign y = \\t$1 ;\nendmodule\n"
        self.assertTrue(share(text, text.replace("$2", "$9").replace("$1", "$8")))
        self.assertFalse(share(text, text.replace("y = \\t$1", "y = \\t$2")))
        ports = "module NAME (\\p$1 , \\p$2 );\nendmodule\n"
        self.assertFalse(share(ports, ports.replace("$2", "$3")))
        child = "module NAME (x, y);\n  child c (\n    .\\p$1 (x),\n    .\\p$2 (y)\n  );\nendmodule\n"
        self.assertFalse(share(child, child.replace("(x)", "(z)").replace("(y)", "(x)").replace("(z)", "(y)")))
        self.assertFalse(share(child, child.replace("$1", "$3")))

    def test_a_shared_module_keeps_its_users(self):
        """An input that takes the name of an instance makes Yosys escape the instance."""
        graph = GraphBuilder("escaped", "", "")
        graph.output(graph.node("n_63", "inPort", [], WORD), "same")
        x = graph.node("x", "inPort", [], WORD)
        for name in "abc":  # The instance of c is named n_63.
            graph.nodes.append(subsystem(name, scale(3, 1), []))
            graph.edges.append({"id": "to_" + name, "source": x[0], "sourceHandle": "dout_0", "target": name, "targetHandle": "x"})
            graph.output((name, "y", WORD), "y_" + name)
        files = [file for file in generate_files(normalize_and_validate_ir(graph.module())[0]) if file["filename"].endswith(".v")]
        self.assertEqual(len(files), 2)
        top = next(file["content"] for file in files if file["filename"] == "escaped.v")
        self.assertRegex(top, r"\\n_63\$\d+ ")
        child = next(file["filename"][:-2] for file in files if file["filename"] != "escaped.v")
        self.assertEqual(top.count(f" {child} "), 3)
        # A user in an unknown form fails the export and never leaves a missing module.
        parent = "module top (x);\n  b #(1) i (x);\nendmodule\n"
        texts = {"top": parent, "a": "module a (x);\nendmodule\n", "b": "module b (x);\nendmodule\n"}
        with self.assertRaises(VerilogConversionError):
            share_identical_modules([{"filename": f"{name}.v", "content": text, "trace": []} for name, text in texts.items()])

    @unittest.skipUnless(RTL, "needs Icarus Verilog")
    def test_shared_modules_simulate_like_the_graph(self):
        module, _ = normalize_and_validate_ir(design())
        samples = [1, 2, -3, 100, 0, 7, -32768, 32767, 5, 0, 0, 0]
        ports = [port for port in describe_channels(module) if port["role"] != "internal"]
        expected = simulate(module, samples)
        with tempfile.TemporaryDirectory() as work:
            actual = cosimulate(module, {"x": samples}, ports, [False] * len(samples), Path(work),
                                "icarus", temporary=True)
        self.assertEqual(set(actual), {"y_a", "y_b", "y_c", "y_deep"})
        self.assertEqual(actual, {name: expected[name] for name in actual})


if __name__ == "__main__":
    unittest.main(argv=[value for value in sys.argv if value != "--rtl"])
