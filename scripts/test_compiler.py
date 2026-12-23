"""Independent expected-value checks. Pass --rtl to run the same vectors in Icarus."""
import json
from math import isqrt
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "flow-build/flowbuild"))

from app import internal_client
from app.services.cosim import cosimulate
from app.services.dsp_graphs import GraphBuilder, fmt
from app.services.experiments import describe_channels
from app.services.ir_schema import IRValidationError, normalize_and_validate_ir

RTL = "--rtl" in sys.argv


class CompilerTests(unittest.TestCase):
    def check_hardware(self, module, inputs, expected):
        module, _ = normalize_and_validate_ir(module)
        clocks = len(next(iter(expected.values())))
        response = internal_client().post("/api/simulate/batch", json={
            "module": module, "inputs": inputs, "clocks": clocks, "samplePhase": "post_edge",
        })
        self.assertEqual(response.status_code, 200, response.json.get("error"))
        signals = response.json["signals"]
        with self.subTest(backend="Amaranth"):
            self.assertEqual({name: list(map(int, signals[name])) for name in expected}, expected)
        if RTL:
            ports = [p for p in describe_channels(module) if p["role"] != "internal"]
            with self.subTest(backend="Icarus"), tempfile.TemporaryDirectory() as work:
                actual = cosimulate(module, inputs, ports, [False] * clocks, Path(work),
                                    "icarus", temporary=True)
                self.assertEqual(actual, expected)

    def test_mixed_complex_arithmetic(self):
        g = GraphBuilder("mixed_arithmetic", "", "")
        inputs, expected = {}, {}
        for lanes in (1, 2):
            def shape(width, fraction, complex):
                return dict(fmt(width, fraction, complex=complex), parallelization=lanes)

            a = g.node(f"a{lanes}", "inPort", [], shape(8, 2, True))
            b = g.node(f"b{lanes}", "inPort", [], shape(8, 1, False))
            for lane in range(lanes):
                suffix = f"_{lane}" if lanes > 1 else ""
                inputs[f"a{lanes}_re{suffix}"] = [2, -5, -128, 127] if lane == 0 else [7, -11, 127, -128]
                inputs[f"a{lanes}_im{suffix}"] = [3, 7, 127, -128] if lane == 0 else [8, -3, -128, 127]
                inputs[f"b{lanes}{suffix}"] = [5, -4, -128, 127] if lane == 0 else [9, 1, 127, -128]
            for kind in ("adder", "subtractor", "multiplier"):
                for reverse in (False, True):
                    tag = f"{kind}_{lanes}_{int(reverse)}"
                    product = kind == "multiplier"
                    result = shape(16, 3, True) if product else shape(10, 2, True)
                    g.output(g.node("unit_" + tag, kind, [b, a] if reverse else [a, b], result), tag)
                    for lane in range(lanes):
                        suffix = f"_{lane}" if lanes > 1 else ""
                        x = inputs[f"a{lanes}_re{suffix}"]
                        y = inputs[f"a{lanes}_im{suffix}"]
                        z = inputs[f"b{lanes}{suffix}"]
                        # Convert raw Q2 and Q1 operands to exact values, then back to output units.
                        results = []
                        for re, im, scalar in zip(x, y, z):
                            left, right = complex(re, im) / 4, scalar / 2
                            if reverse:
                                left, right = right, left
                            value = {"adder": left + right, "subtractor": left - right,
                                     "multiplier": left * right}[kind]
                            results.append(value * (8 if product else 4))
                        expected[f"{tag}_re{suffix}"] = [int(r.real) for r in results]
                        expected[f"{tag}_im{suffix}"] = [int(r.imag) for r in results]
        self.check_hardware(g.module(), inputs, expected)

    def test_unsigned_and_signed_unary(self):
        g = GraphBuilder("unary_arithmetic", "", "")
        inputs, expected = {}, {}
        for name, signed, samples in [
            ("u", False, [0, 1, 127, 128, 129, 255]),
            ("s", True, [0, 1, 127, -128, -127, -1]),
        ]:
            x = g.node(name, "inPort", [], fmt(8, signed=signed))
            inputs[name] = samples
            g.output(g.node("abs_" + name, "abs", [x], fmt(8, signed=False)), "magnitude_" + name)
            g.output(g.node("neg_" + name, "negate", [x], fmt(9)), "negative_" + name)
            expected["magnitude_" + name] = [abs(v) for v in samples]
            expected["negative_" + name] = [-v for v in samples]
            z = g.node("z" + name, "inPort", [], fmt(8, signed=signed, complex=True))
            imag = samples[::-1]
            inputs[f"z{name}_re"], inputs[f"z{name}_im"] = samples, imag
            mag = g.node("abs_z" + name, "abs", [z], fmt(8 if signed else 9, signed=False))
            neg = g.node("neg_z" + name, "negate", [z], fmt(9, complex=True))
            g.output(mag, "mag_z" + name)
            g.output(neg, "negative_z" + name)
            expected["mag_z" + name] = [isqrt(x*x + y*y) for x, y in zip(samples, imag)]
            expected[f"negative_z{name}_re"] = [-v for v in samples]
            expected[f"negative_z{name}_im"] = [-v for v in imag]
        self.check_hardware(g.module(), inputs, expected)

    def test_editor_delay_preserves_lanes(self):
        module = json.loads(subprocess.check_output(["node", ROOT / "scripts/test_compiler.mjs"]))
        unit = module["graph"]["nodes"][1]["data"]
        self.assertEqual(unit["inputPorts"][0]["signal"], unit["outputPorts"][0]["signal"])
        self.check_hardware(module, {"x_0": [1, 3], "x_1": [2, 4]}, {"y_0": [1, 3], "y_1": [2, 4]})

    def test_layout_mismatch_is_diagnosed(self):
        for source_lanes, target_lanes in [(2, 1), (1, 2)]:
            g = GraphBuilder("bad_delay", "", "")
            x = g.node("x", "inPort", [], dict(fmt(8), parallelization=source_lanes))
            g.output(g.node("unit", "delay", [x], dict(fmt(8), parallelization=target_lanes)), "y")
            with self.assertRaises(IRValidationError) as error:
                normalize_and_validate_ir(g.module())
            self.assertEqual(error.exception.diagnostics[0].code, "E_BLOCK_SIGNAL_RELATION")

    def test_parallel_control(self):
        g = GraphBuilder("enabled_delay", "", "")
        data = dict(fmt(8, complex=True), parallelization=2)
        x = g.node("x", "inPort", [], data)
        enable = g.node("en", "inPort", [], fmt(1, signed=False))
        g.output(g.node("unit", "delay", [x, enable], data, params={"useClockEnable": True},
                        input_names=["din_0", "enable"]), "y")
        inputs, expected = {"en": [1, 0, 1]}, {}
        for i, suffix in enumerate(("re_0", "re_1", "im_0", "im_1"), 1):
            inputs["x_" + suffix] = [i, 2*i, -i]
            expected["y_" + suffix] = [i, i, -i]
        self.check_hardware(g.module(), inputs, expected)

    def test_binary_operators_require_two_operands(self):
        # Missing din_1 must not fall back to the first operand and silently square it.
        for kind in ("adder", "subtractor", "multiplier"):
            with self.subTest(kind=kind):
                g = GraphBuilder("missing_operand", "", "")
                x = g.node("x", "inPort", [], fmt(8))
                g.output(g.node("unit", kind, [x], fmt(16)), "y")
                with self.assertRaises(IRValidationError) as error:
                    normalize_and_validate_ir(g.module())
                self.assertIn(("unit", "E_ARITHMETIC_PORT_COUNT"),
                              [(d.node_id, d.code) for d in error.exception.diagnostics])

    def test_legacy_arithmetic_rejected_consistently(self):
        g = GraphBuilder("legacy_adder", "", "")
        x = g.node("x", "inPort", [], fmt(8))
        g.output(g.node("unit", "adder", [x, x], fmt(8)), "y")
        module = dict(g.module(), formatVersion=1)
        client = internal_client()
        for route in ("validate/", "simulate/batch", "generate-hdl/"):
            with self.subTest(route=route):
                response = client.post("/api/" + route, json={"module": module, "inputs": {"x": [4]}})
                self.assertEqual(response.status_code, 422)
                self.assertEqual(response.json["diagnostics"][0]["code"], "E_ARITHMETIC_OUTPUT_TYPE")

    def test_port_defaults_and_prevalidated_lowering(self):
        from app.services.hdl_generator import generate_amaranth, generate_validated_amaranth
        g = GraphBuilder("legacy_defaults", "", "")
        g.output(g.node("x", "inPort", [], {}), "y")
        raw = dict(g.module(), formatVersion=1)
        module, diagnostics = normalize_and_validate_ir(raw)
        self.assertTrue(any(d["code"] == "W_IR_MIGRATED" for d in diagnostics))
        self.assertEqual(normalize_and_validate_ir(module), (module, []))
        port = module["graph"]["nodes"][0]["data"]["outputPorts"][0]
        self.assertEqual((port["widthValue"], port["signed"]), (16, True))
        before = json.dumps(module, sort_keys=True)
        self.assertEqual(generate_amaranth(raw), generate_validated_amaranth(module))
        self.assertEqual(json.dumps(module, sort_keys=True), before)
        values = [-32768, 4, 5, 32767]
        self.check_hardware(module, {"x": values}, {"y": values})

    @staticmethod
    def feedback_module(feedback_input, feedback_output):
        # Both registered and bypass outputs in one child, with reordered boundary references.
        bit = fmt(1, signed=False)
        child = GraphBuilder("child", "", "")
        a = child.node("a", "inPort", [], bit)
        b = child.node("b", "inPort", [], bit)
        child.output(a, "passthrough")
        child.output(child.delay("state", b, 1), "registered")
        g = GraphBuilder("feedback", "", "")
        x = g.node("x", "inPort", [], bit)
        inv = g.node("inv", "logicalNot", [("box", feedback_output, bit)], bit)
        g.node("box", "module", [inv, x] if feedback_input == "b" else [x, inv],
               bit, outputs=[("dout_0", bit), ("dout_1", bit)])
        data = g.nodes[-1]["data"]
        data["graph"] = child.module()["graph"]
        for p, name in zip(data["inputPorts"], ("b", "a")):
            p["boundaryRef"] = {"nodeId": name, "portId": "dout_0"}
        for p, name in zip(data["outputPorts"], ("registered", "passthrough")):
            p["boundaryRef"] = {"nodeId": name, "portId": "din_0"}
        g.output(("box", "dout_0", bit), "q")
        g.output(("box", "dout_1", bit), "wire_out")
        return g.module()

    def test_hierarchical_feedback(self):
        samples = [1, 0, 0, 1]
        self.check_hardware(self.feedback_module("b", "dout_0"), {"x": samples},
                            {"q": [1, 0, 1, 0], "wire_out": samples})
        self.check_hardware(self.feedback_module("b", "dout_1"), {"x": samples},
                            {"q": [0, 1, 1, 0], "wire_out": samples})

    def test_hierarchical_bypass_loop_is_rejected(self):
        with self.assertRaises(IRValidationError) as error:
            normalize_and_validate_ir(self.feedback_module("a", "dout_1"))
        self.assertEqual({d.node_id for d in error.exception.diagnostics
                          if d.code == "E_COMBINATIONAL_CYCLE"}, {"box", "inv"})

    def test_canonical_only_port_and_mismatched_legacy_wire(self):
        g = GraphBuilder("canonical", "", "")
        x = g.node("x", "inPort", [], fmt(8, 3, signed=False))
        g.output(x, "y")
        module, _ = normalize_and_validate_ir(g.module())
        port = module["graph"]["nodes"][0]["data"]["outputPorts"][0]
        for field in ("widthValue", "signed", "dataType", "fractionBits", "parallelization"):
            del port[field]
        self.check_hardware(module, {"x": [255, 128]}, {"y": [255, 128]})
        legacy = dict(g.module(), formatVersion=1)
        legacy["graph"]["nodes"][1]["data"]["inputPorts"][0]["widthValue"] = 7
        with self.assertRaises(IRValidationError) as error:
            normalize_and_validate_ir(legacy)
        self.assertEqual(error.exception.diagnostics[0].code, "E_EDGE_SIGNAL_MISMATCH")

    def test_deep_combinational_path(self):
        from app.services.graph_analysis import combinational_cycles, topological_sort
        g = GraphBuilder("long_path", "", "")
        bit = fmt(1, signed=False)
        x = g.node("x", "inPort", [], bit)
        for index in range(1200):
            x = g.node(f"inv{index}", "logicalNot", [x], bit)
        g.output(x, "y")
        self.assertEqual(combinational_cycles(g.nodes, g.edges), [])
        self.assertEqual(topological_sort(g.nodes, g.edges), [node["id"] for node in g.nodes])

    def test_indexed_graph_passes(self):
        from app.services.hdl_generator import generate_validated_amaranth
        from app.services.hdl_generator.rtl_trace import instance_paths
        from app.services.probe_manifest import build_probe_manifest

        class CountScans(list):
            scans = 0

            def __iter__(self):
                self.scans += 1
                return super().__iter__()

        def count_scans(branches):
            g = GraphBuilder("parallel_branches", "", "")
            bit = fmt(1, signed=False)
            x = g.node("x", "inPort", [], bit)
            for i in range(branches):
                inv = g.node(f"inv{i}", "logicalNot", [x], bit)
                g.output(inv, f"y{i}")
            # The first fanout edge has no label. A later label names the entire net.
            g.edges[-2]["data"] = {"wireName": "shared-input"}
            graph = g.module()
            module, _ = normalize_and_validate_ir(graph)
            nodes = CountScans(module["graph"]["nodes"])
            edges = CountScans(module["graph"]["edges"])
            module["graph"].update(nodes=nodes, edges=edges)
            source, *_ = generate_validated_amaranth(module)
            self.assertIn("self.shared_input", source)
            self.assertEqual(build_probe_manifest(module)[0]["runtimeName"], "shared_input")
            self.assertEqual(describe_channels(module)[0]["physical"][0]["name"], "shared_input")
            self.assertIn("shared_input", instance_paths(module)[1][""])
            return nodes.scans, edges.scans

        # A fixed number of scans per pass regardless of branching. Avoid timing thresholds.
        self.assertEqual(count_scans(5), count_scans(100))

    def test_editor_mixed_operands_with_parallel_inputs(self):
        module = json.loads(subprocess.check_output(["node", ROOT / "scripts/test_compiler.mjs", "--mixed"]))
        self.check_hardware(module, {"x_re_0": [2], "x_im_0": [3], "x_re_1": [7], "x_im_1": [8],
                                     "b_0": [5], "b_1": [9]},
                            {"y_re_0": [7], "y_im_0": [3], "y_re_1": [16], "y_im_1": [8]})


if __name__ == "__main__":
    if RTL:
        sys.argv.remove("--rtl")
    unittest.main()
