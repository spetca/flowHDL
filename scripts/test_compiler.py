"""Independent expected-value checks. Pass --rtl to run the same vectors in Icarus."""
import json
from math import isqrt
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "flow-build/flowbuild"))

from app import internal_client
from flow_runtime.cosim import cosimulate
from flow_compiler.dsp_graphs import GraphBuilder
from flow_compiler.experiments import describe_channels
from flow_compiler.ir_schema import IRValidationError, normalize_and_validate_ir
from flow_compiler.signals import OLD_FIELDS, descriptor, fmt, from_old_fields, port_format, signal_format, to_old_fields, upgraded_port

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
                return fmt(width, fraction, complex=complex, lanes=lanes)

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

    def test_unsigned_subtraction_can_keep_its_sign(self):
        """0 - 5 wraps to 507 in nine unsigned bits. The signed format of the same width holds every difference."""
        g = GraphBuilder("unsigned_subtraction", "", "")
        left, right = [0, 5, 255, 0, 200], [5, 0, 0, 255, 100]
        a, b = (g.node(name, "inPort", [], fmt(8, signed=False)) for name in "ab")
        half = g.node("half", "inPort", [], fmt(8, 1, signed=False))
        for signed in (False, True):
            g.output(g.node(f"minus_{signed}", "subtractor", [a, b], fmt(9, signed=signed)), f"y_{signed}")
            g.output(g.node(f"half_{signed}", "subtractor", [a, half], fmt(10, 1, signed=signed)), f"z_{signed}")
        self.check_hardware(g.module(), {"a": left, "b": right, "half": right}, {
            "y_False": [(x - y) % 512 for x, y in zip(left, right)], "y_True": [x - y for x, y in zip(left, right)],
            "z_False": [(2 * x - y) % 1024 for x, y in zip(left, right)], "z_True": [2 * x - y for x, y in zip(left, right)]})
        for wrong in (fmt(10), fmt(8), fmt(9, 1)):
            with self.assertRaisesRegex(IRValidationError, "exactly .*signed format of that width also works"):
                normalize_and_validate_ir(self.one_block("subtractor", [fmt(8, signed=False)] * 2, wrong))
        with self.assertRaisesRegex(IRValidationError, "exactly"):
            normalize_and_validate_ir(self.one_block("subtractor", [fmt(8)] * 2, fmt(9, signed=False)))

    def test_fraction_bits_below_zero(self):
        """One raw step is 2, 4 or 8 here. Every conversion between raw integers and values has to be exact."""
        from flow_client import SignalTrace
        from flow_compiler.experiments import prepare_experiment
        from flow_compiler.simulation import simulate_batch
        for fraction, samples, raw in ((-1, [12, -12, 13, 15], [6, -6, 6, 8]),
                                       (-3, [2**60 + 8, 2**60 + 4, 2**60 + 12, -2**60 - 8], [2**57 + 1, 2**57, 2**57 + 2, -2**57 - 1])):
            module = self.one_block("delay", [fmt(64, fraction)], fmt(64, fraction), params={"delay": 1})
            source = module["graph"]["nodes"][0]["data"]["name"]
            prepared, channels = prepare_experiment({"module": module, "inputs": {source: samples}, "units": "signal"})
            self.assertEqual(prepared["inputs"][source], raw)
            channel = next(item for item in channels if item["role"] == "input")
            signal = SignalTrace(channel, {channel["physical"][0]["name"]: raw})
            self.assertEqual(signal.real, tuple(value * 2**-fraction for value in raw))
        run = simulate_batch({"module": self.one_block("negate", [fmt(8, -1)], fmt(9, -1)), "clocks": 1, "inputs": {source: [6]}})
        self.assertEqual({value for name, (value,) in run["interpreted"].items()}, {12, -12})
        self.assertEqual(run["interpreted"].keys(), run["signals"].keys())  # Also the output port.
        wide = self.one_block("negate", [fmt(1200, 1)], fmt(1201, 1))  # Its values are too large for a float.
        run = simulate_batch({"module": wide, "clocks": 1, "inputs": {source: [2**1190]}})
        self.assertEqual({value for name, (value,) in run["interpreted"].items()}, {2**1189, -2**1189})

    def test_design_names_that_the_generated_code_uses(self):
        """The exported Python runs on its own, also for a design called "signal"."""
        from flow_compiler.hdl_generator import generate_amaranth
        for name in ("module", "signal", "memory", "reset inserter", "value error", "elaboratable", "const", "filter"):
            module = {**self.one_block("delay", [fmt(8)], fmt(8), params={"delay": 2}), "name": name}
            with tempfile.TemporaryDirectory() as directory:
                path = Path(directory) / "design.py"
                path.write_text(generate_amaranth(module)[0], encoding="utf-8")
                result = subprocess.run([sys.executable, path, "verilog"], capture_output=True, text=True)
            self.assertEqual((result.returncode, result.stderr), (0, ""), name)
            self.assertIn("endmodule", result.stdout)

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
            x = g.node("x", "inPort", [], fmt(8, lanes=source_lanes))
            g.output(g.node("unit", "delay", [x], fmt(8, lanes=target_lanes)), "y")
            with self.assertRaises(IRValidationError) as error:
                normalize_and_validate_ir(g.module())
            self.assertEqual(error.exception.diagnostics[0].code, "E_BLOCK_SIGNAL_RELATION")

    def test_parallel_control(self):
        g = GraphBuilder("enabled_delay", "", "")
        data = fmt(8, complex=True, lanes=2)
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
        from flow_compiler.hdl_generator import generate_amaranth, generate_validated_amaranth
        g = GraphBuilder("legacy_defaults", "", "")
        g.output(g.node("x", "inPort", [], fmt(16)), "y")
        raw = dict(g.module(), formatVersion=1)
        for node in raw["graph"]["nodes"]:
            for port in node["data"]["inputPorts"] + node["data"]["outputPorts"]:
                del port["signal"]
        module, diagnostics = normalize_and_validate_ir(raw)
        self.assertTrue(any(d["code"] == "W_IR_MIGRATED" for d in diagnostics))
        self.assertEqual(normalize_and_validate_ir(module), (module, []))
        port = module["graph"]["nodes"][0]["data"]["outputPorts"][0]
        self.assertEqual(port_format(port), fmt(16))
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

    @staticmethod
    def one_block(kind, sources, output, params=None, names=None, outputs=None):
        g = GraphBuilder("one_block", "", "")
        inputs = [g.node(f"x{i}", "inPort", [], shape) for i, shape in enumerate(sources)]
        unit = g.node("unit", kind, inputs, output, params=params, input_names=names, outputs=outputs)
        for i, (handle, shape) in enumerate(outputs or [("dout_0", output)]):
            g.output((unit[0], handle, shape), f"y{i}")
        return g.module()

    def test_value_changing_outputs_are_rejected(self):
        u, s, bit = fmt(8, signed=False), fmt(8), fmt(1, signed=False)
        mux = {"names": ["sel", "din_0", "din_1"]}
        cases = {
            "negate narrows": ("negate", [s], fmt(4), {}),
            "negate loses the most negative value": ("negate", [s], fmt(8), {}),
            "negate drops the sign": ("negate", [u], fmt(9, signed=False), {}),
            "negate moves the binary point": ("negate", [fmt(8, 4)], fmt(9), {}),
            "complex negate narrows": ("negate", [fmt(8, complex=True)], fmt(8, complex=True), {}),
            "not narrows": ("logicalNot", [u], fmt(3, signed=False), {}),
            "and narrows": ("logicalAnd", [u, u], fmt(3, signed=False), {}),
            "or narrows": ("logicalOr", [bit, u], bit, {}),
            "xor narrows": ("logicalXor", [u, u], fmt(7, signed=False), {}),
            "gain moves the binary point": ("gain", [fmt(8, 4)], fmt(8), {"params": {"gain": 1}}),
            "accumulator moves the binary point": ("accumulator", [fmt(8, 4)], fmt(16), {}),
            "mux narrows": ("mux2", [bit, s, s], fmt(4), mux),
            "mux reads unsigned as signed": ("mux2", [bit, s, u], s, mux),
            "mux drops the sign": ("mux2", [bit, u, s], u, mux),
            "indexed mux narrows": ("muxN", [bit, s, fmt(9)], s, {"params": {"numInputs": 2}, **mux}),
            "switch narrows": ("multiportSwitch", [bit, s, fmt(9)], s, {"params": {"numInputs": 2}, **mux}),
            "demux narrows one branch": ("demux2", [bit, s], None,
                {"names": ["sel", "din_0"], "outputs": [("dout_0", s), ("dout_1", fmt(7))]}),
            "concat drops the first input": ("bitConcat", [u, u], fmt(9, signed=False), {"params": {"numInputs": 2}}),
            "slice narrows": ("bitSlice", [u], fmt(3, signed=False), {"params": {"hi": 7, "lo": 0}}),
            "compare reads true as -1": ("compare", [s, s], fmt(1), {"params": {"operation": "eq"}}),
            "quantize flag reads true as -1": ("quantize", [s], None,
                {"outputs": [("dout_0", fmt(4)), ("overflow", fmt(1))]}),
        }
        for name, (kind, sources, output, options) in cases.items():
            with self.subTest(name), self.assertRaises(IRValidationError) as error:
                normalize_and_validate_ir(self.one_block(kind, sources, output, **options))
            self.assertEqual({(d.node_id, d.code) for d in error.exception.diagnostics},
                             {("unit", "E_BLOCK_OUTPUT_FORMAT")}, name)
        with self.assertRaisesRegex(IRValidationError, "different fraction bits. Add a Quantize"):
            normalize_and_validate_ir(self.one_block("mux2", [bit, fmt(8, 4), s], fmt(8, 4), **mux))

    def test_nco_output_width_matches_its_parameter(self):
        def module(width):
            return self.one_block("nco", [fmt(16, signed=False)], None, names=["phase_inc"],
                params={"accum_width": 16, "lut_size": 6, "output_width": 12, "phase_trunc": 0},
                outputs=[("sin", fmt(width)), ("cos", fmt(width))])
        normalize_and_validate_ir(module(12))
        with self.assertRaises(IRValidationError) as error:
            normalize_and_validate_ir(module(8))
        self.assertEqual([(d.port_id, d.code) for d in error.exception.diagnostics],
                         [("sin", "E_BLOCK_OUTPUT_FORMAT"), ("cos", "E_BLOCK_OUTPUT_FORMAT")])

    def test_wrong_data_port_counts_are_rejected(self):
        s, bit = fmt(8), fmt(1, signed=False)
        names = ["sel", "din_0", "din_1", "din_2"]
        for kind, sources, options in [
            ("negate", [s, s], {}),
            ("logicalAnd", [s], {}),
            ("mux2", [bit, s, s, s], {"names": names}),
            ("muxN", [bit, s, s, s], {"names": names, "params": {"numInputs": 2}}),
            ("bitConcat", [s, s, s], {"params": {"numInputs": 2}}),
        ]:
            with self.subTest(kind=kind), self.assertRaises(IRValidationError) as error:
                normalize_and_validate_ir(self.one_block(kind, sources, fmt(32), **options))
            self.assertIn(("unit", "E_BLOCK_PORT_COUNT"),
                          [(d.node_id, d.code) for d in error.exception.diagnostics], kind)

    def test_value_preserving_outputs_keep_exact_values(self):
        u, s, bit = fmt(8, signed=False), fmt(8), fmt(1, signed=False)
        mux = {"names": ["sel", "din_0", "din_1"]}
        values, raw = [-128, 100, -1], [128, 100, 255]
        for kind, sources, output, options, inputs, expected in [
            ("negate", [s], fmt(9), {}, [values], [128, -100, 1]),
            ("negate", [s], fmt(16), {}, [values], [128, -100, 1]),
            ("logicalAnd", [u, u], u, {}, [raw, [255, 15, 129]], [128, 4, 129]),
            ("gain", [fmt(8, 4)], fmt(12, 4), {"params": {"gain": 7}}, [values], [-896, 700, -7]),
            # A gain output may be too narrow by design. Its documented behaviour is to wrap.
            ("gain", [s], s, {"params": {"gain": 100}}, [values], [0, 16, -100]),
            ("mux2", [bit, s, u], fmt(9), mux, [[1, 0, 1], values, raw], [-128, 100, -1]),
            ("mux2", [bit, s, u], fmt(9), mux, [[0, 0, 0], values, raw], raw),
            ("bitConcat", [u, u], fmt(16, signed=False), {"params": {"numInputs": 2}},
             [raw, [255, 1, 0]], [128*256 + 255, 100*256 + 1, 255*256]),
            ("bitSlice", [u], fmt(4, signed=False), {"params": {"hi": 7, "lo": 4}}, [raw], [8, 6, 15]),
        ]:
            with self.subTest(kind=kind, output=output):
                self.check_hardware(self.one_block(kind, sources, output, **options),
                                    {f"x{i}": samples for i, samples in enumerate(inputs)}, {"y0": expected})

    def test_verilog_conversion_failure_is_an_error(self):
        module = self.one_block("negate", [fmt(8)], fmt(9))
        for target in ("flow_compiler.verilog.convert", "flow_compiler.verilog.load_design_class"):
            with self.subTest(target=target), mock.patch(target, side_effect=RuntimeError("no converter")), \
                    self.assertLogs("app.routes.generate_hdl", "ERROR"):
                response = internal_client().post("/api/generate-hdl/", json={"module": module})
                self.assertEqual(response.status_code, 500)
                self.assertIs(response.json["success"], False)
                self.assertNotIn("files", response.json)
                self.assertEqual(response.json["error"], "Verilog conversion failed: no converter")
                self.assertEqual(response.json["diagnostics"][0]["code"], "E_VERILOG_CONVERSION")

    def test_omitted_input_count_uses_the_catalog_default(self):
        data = [11, 22, 33, 44]
        for kind in ("muxN", "multiportSwitch"):
            for params in ({"numInputs": 4}, None):
                with self.subTest(kind=kind, params=params):
                    module = self.one_block(kind, [fmt(2, signed=False), *[fmt(8)] * 4], fmt(8), params=params,
                                            names=["sel", "din_0", "din_1", "din_2", "din_3"])
                    inputs = {"x0": [0, 1, 2, 3], **{f"x{i + 1}": [value] * 4 for i, value in enumerate(data)}}
                    self.check_hardware(module, inputs, {"y0": data})

    def test_omitted_parameters_match_explicit_defaults(self):
        from flow_compiler.block_contracts import get_block_contract_catalog
        from flow_compiler.hdl_generator import generate_amaranth
        cases = json.loads(subprocess.check_output(["node", ROOT / "scripts/primitive_cases.mjs"]))
        compiled = set()

        def lower(module, params):
            unit = next(node for node in module["graph"]["nodes"] if node["id"] == "unit")
            unit["data"]["params"] = [{"id": key, "name": key, "value": value} for key, value in params.items()]
            try:
                return generate_amaranth(module)[0]
            except IRValidationError as error:
                return [d.as_dict() for d in error.diagnostics]

        for kind, module in cases.items():
            specs = get_block_contract_catalog()["blocks"][kind]["parameters"]
            required = {key: spec.get("default") for key, spec in specs.items() if spec["required"]}
            defaults = {key: spec.get("default") for key, spec in specs.items()}
            # Without this parameter a FIR uses its original integer coefficient format.
            defaults.pop("coefficientFractionBits", None)
            explicit = lower(module, defaults)
            with self.subTest(kind=kind):
                self.assertEqual(lower(module, required), explicit)
            if specs and isinstance(explicit, str):
                compiled.add(kind)
        self.assertLessEqual({"muxN", "bitConcat", "bitRotate", "delay", "gain", "ram", "rom"}, compiled)

    def test_port_list_order_does_not_change_hardware(self):
        from flow_compiler.hdl_generator import generate_amaranth
        cases = json.loads(subprocess.check_output(["node", ROOT / "scripts/primitive_cases.mjs"]))
        cases.pop("blackbox", None)  # External modules connect by name and keep their declared order.
        reordered = set()
        for kind, module in cases.items():
            expected = generate_amaranth(module)[0]
            data = next(node for node in module["graph"]["nodes"] if node["id"] == "unit")["data"]
            if len(data["inputPorts"]) < 2 and len(data["outputPorts"]) < 2:
                continue
            for shift in range(1, max(len(data["inputPorts"]), len(data["outputPorts"]))):
                changed = json.loads(json.dumps(module))
                unit = next(node for node in changed["graph"]["nodes"] if node["id"] == "unit")["data"]
                for key in ("inputPorts", "outputPorts"):
                    unit[key] = unit[key][shift:] + unit[key][:shift]
                with self.subTest(kind=kind, shift=shift):
                    self.assertEqual(generate_amaranth(changed)[0], expected)
            reordered.add(kind)
        self.assertLessEqual({"subtractor", "muxN", "compare", "quantize", "complexToRealImag", "trueDualRAM"}, reordered)

    def test_reordered_ports_keep_readings_and_probe_names(self):
        from flow_compiler.probe_manifest import build_probe_manifest
        a, b = fmt(8, 4), fmt(8, 1)
        module = self.one_block("subtractor", [a, b], fmt(12, 4))
        changed = json.loads(json.dumps(module))
        changed["graph"]["nodes"][2]["data"]["inputPorts"].reverse()
        responses = []
        for design in (module, changed):
            response = internal_client().post("/api/simulate/batch", json={
                "module": design, "inputs": {"x0": [16], "x1": [2]}, "clocks": 1})
            self.assertEqual(response.status_code, 200, response.json)
            responses.append(response.json)
        self.assertEqual(responses[1]["signals"], responses[0]["signals"])
        self.assertEqual(responses[1].get("interpreted"), responses[0].get("interpreted"))
        manifests = [build_probe_manifest(normalize_and_validate_ir(design)[0]) for design in (module, changed)]
        self.assertEqual(manifests[1], manifests[0])

    def test_port_ids_without_one_role_are_rejected(self):
        s = fmt(8)
        for names in (["minuend", "subtrahend"], ["din_0", "subtrahend"], ["a", "din_0"]):
            module = self.one_block("subtractor", [s, s], fmt(9), names=names)
            with self.subTest(names=names), self.assertRaises(IRValidationError) as error:
                normalize_and_validate_ir(module)
            self.assertIn("E_BLOCK_PORT_ID", {d.code for d in error.exception.diagnostics})

    def test_stored_values_must_fit_their_format(self):
        s, u = fmt(8), fmt(8, signed=False)
        fir = {"tapCount": 3, "coefficients": "1,2,3"}
        cases = [
            ("constant", [], u, "value", [0, 255], [-1, 256]),
            ("constant", [], s, "value", [-128, 127], [-129, 128]),
            ("constant", [], fmt(4, signed=False, complex=True), "value", [15], [16]),
            ("delay", [s], s, "initialValue", [-128, 127], [-129, 128]),
            ("accumulator", [u], fmt(9, signed=False), "initialValue", [511], [-1, 512]),
            ("fir", [s], fmt(20), "initialValue", [-128, 127], [-129, 128]),
        ]
        for kind, sources, output, parameter, accepted, rejected in cases:
            for value in accepted + rejected:
                params = {parameter: value, **(fir if kind == "fir" else {})}
                module = self.one_block(kind, sources, output, params=params)
                with self.subTest(kind=kind, value=value):
                    if value in accepted:
                        normalize_and_validate_ir(module)
                        continue
                    with self.assertRaises(IRValidationError) as error:
                        normalize_and_validate_ir(module)
                    self.assertEqual({d.code for d in error.exception.diagnostics}, {"E_BLOCK_PARAMETER_RANGE"})

    def test_results_that_can_be_negative_need_a_signed_output(self):
        s, u, out = fmt(8), fmt(8, signed=False), fmt(16, signed=False)
        for kind, source, params in (("gain", s, {"gain": 0}), ("fir", u, {"tapCount": 2, "coefficients": "1,-0"})):
            normalize_and_validate_ir(self.one_block(kind, [source], out, params=params))
        for gain in ("abc", None, [1]):
            with self.subTest(gain=gain), self.assertRaises(IRValidationError) as error:
                normalize_and_validate_ir(self.one_block("gain", [u], out, params={"gain": gain}))
            self.assertEqual({d.code for d in error.exception.diagnostics}, {"E_BLOCK_PARAMETER_TYPE"})
        cases = [("gain", s, {"gain": 1}), ("gain", u, {"gain": -1}), ("accumulator", s, {}),
                 ("fir", s, {}), ("fir", u, {"tapCount": 2, "coefficients": "1,-1"})]
        for kind, source, params in cases:
            with self.subTest(kind=kind, params=params), self.assertRaises(IRValidationError) as error:
                normalize_and_validate_ir(self.one_block(kind, [source], out, params=params))
            self.assertEqual({d.code for d in error.exception.diagnostics}, {"E_BLOCK_OUTPUT_FORMAT"})

    def test_extra_and_missing_data_ports_are_rejected(self):
        s = fmt(8)
        for kind in ("delay", "bitShiftLeft", "bitRotate", "fir", "constant", "ground"):
            count = 0 if kind in {"constant", "ground"} else 1
            for inputs in {count + 1, max(0, count - 1)} - {count}:
                with self.subTest(kind=kind, inputs=inputs), self.assertRaises(IRValidationError) as error:
                    normalize_and_validate_ir(self.one_block(kind, [s] * inputs, s))
                self.assertIn("E_BLOCK_PORT_COUNT", {d.code for d in error.exception.diagnostics})
        nco = self.one_block("nco", [fmt(16, signed=False)], None, names=["phase_inc"], outputs=[("sin", fmt(16))])
        for module in (nco, self.one_block("terminate", [s], s), self.one_block("compare", [s] * 3, fmt(1, signed=False))):
            with self.assertRaises(IRValidationError) as error:
                normalize_and_validate_ir(module)
            self.assertIn("E_BLOCK_PORT_COUNT", {d.code for d in error.exception.diagnostics})

    def test_every_ram_port_is_checked(self):
        address, data, bit = fmt(2, signed=False), fmt(8), fmt(1, signed=False)
        wrong_addresses = [fmt(3, signed=False), fmt(1, signed=False), fmt(2), fmt(2, 1, False), fmt(2, signed=False, complex=True),
                           fmt(2, signed=False, lanes=2)]
        for kind, inputs, outputs in (
                ("ram", "adw", [data]), ("simpleDualRAM", "adaw", [data]), ("dualRAM", "adaw", [data, data]),
                ("trueDualRAM", "adadww", [data, data, bit])):
            forms = [{"a": address, "d": data, "w": bit}[port] for port in inputs]
            controls = [f"we{suffix}" for suffix in (("_a", "_b") if kind == "trueDualRAM" else ("",))]
            names = [f"din_{i}" for i in range(len(inputs) - len(controls))] + controls

            def check(inputs, outputs):
                module = self.one_block(kind, inputs, None, names=names,
                                        outputs=[(f"dout_{i}", form) for i, form in enumerate(outputs)])
                normalize_and_validate_ir(module)

            check(forms, outputs)
            for position, port in enumerate(inputs):
                for wrong in {"a": wrong_addresses, "d": [fmt(7), fmt(8, 1)], "w": []}[port]:
                    with self.subTest(kind, position=position, wrong=wrong), \
                            self.assertRaisesRegex(IRValidationError, "RAM (address|depth|write/read)"):
                        check([*forms[:position], wrong, *forms[position + 1:]], outputs)
            if kind == "trueDualRAM":
                with self.assertRaisesRegex(IRValidationError, "collision output"):
                    check(forms, [data, data, fmt(2, signed=False)])

    def test_output_names_do_not_matter_to_an_oscillator(self):
        from flow_compiler.hdl_generator import generate_amaranth
        step, wave = fmt(32, signed=False), fmt(16)
        source = [generate_amaranth(self.one_block(
            "nco", [step], None, names=[phase], outputs=[(sine, wave), (cosine, wave)]))[0]
            for phase, sine, cosine in (("phase_inc", "sin", "cos"), ("din_0", "dout_0", "dout_1"))]
        for text in source:
            self.assertRegex(text, r"_sine_rom_\w+ = Memory\(width=16, depth=256,")  # A quarter of the wave.

    def test_black_box_ports_are_scalar(self):
        for form in (fmt(8, complex=True), fmt(8, lanes=2)):
            with self.assertRaisesRegex(IRValidationError, "Black Box currently supports real scalar"):
                normalize_and_validate_ir(self.one_block("blackbox", [form], None, names=["a"], outputs=[("y", fmt(8))],
                                                         params={"module_name": "box", "hdl_language": "verilog"}))

    def test_black_box_exports_with_its_instance(self):
        s = fmt(8)
        source = ("module twice(input clk, input rst_n, input signed [7:0] a, output reg signed [7:0] y);\n"
                  "always @(posedge clk) if (!rst_n) y <= 0; else y <= a <<< 1;\nendmodule\n")
        module = self.one_block("blackbox", [s], None, names=["a"], outputs=[("y", s)],
                                params={"module_name": "twice", "hdl_language": "verilog", "hdl_content": source})
        nested = self.nest(module)
        for name, design in (("top", module), ("nested", nested)):
            response = internal_client().post("/api/generate-hdl/", json={"module": design})
            with self.subTest(name), tempfile.TemporaryDirectory() as work:
                self.assertEqual(response.status_code, 200, response.json)
                files = [f for f in response.json["files"] if f["filename"].endswith(".v")]
                self.assertTrue(any("twice" in f["content"] and "rst_n" in f["content"] and f["filename"] != "twice.v"
                                    for f in files))
                if RTL:
                    paths = [Path(work) / f["filename"] for f in files]
                    for path, file in zip(paths, files):
                        path.write_text(file["content"], encoding="utf-8")
                    subprocess.run(["iverilog", "-Wall", "-o", "/dev/null", *paths], check=True)

    @staticmethod
    def nest(module):
        """Put every block of a design with ports x0 and y0 inside one subsystem."""
        ports = {n["id"]: n["data"] for n in module["graph"]["nodes"]}
        g = GraphBuilder("outer", "", "")
        source, sink = ports["x0"]["outputPorts"][0], ports["y0"]["inputPorts"][0]
        x = g.node("x0", "inPort", [], port_format(source))
        unit = g.node("inner", "module", [x], port_format(sink))
        g.output(unit, "y0")
        outer = g.module()
        data = next(n for n in outer["graph"]["nodes"] if n["id"] == "inner")["data"]
        data.update(params=[], graph=module["graph"])
        return outer

    def test_shift_amount_port(self):
        s, names = fmt(8), ["din_0", "amount"]
        module = self.one_block("bitShiftLeft", [s, fmt(3, signed=False)], s, names=names)
        module["graph"]["nodes"][2]["data"]["inputPorts"].reverse()
        self.check_hardware(module, {"x0": [3, 3, 3], "x1": [0, 2, 7]}, {"y0": [3, 12, -128]})
        wide = self.one_block("bitShiftLeft", [s, fmt(16, signed=False)], s, names=names)
        self.check_hardware(wide, {"x0": [3] * 4, "x1": [2, 8, 9, 65535]}, {"y0": [12, 0, 0, 0]})
        lanes = fmt(3, signed=False, lanes=2)
        for amount in (fmt(3), fmt(17, signed=False), fmt(4, 1, signed=False), fmt(3, signed=False, complex=True), lanes):
            with self.subTest(amount=amount), self.assertRaises(IRValidationError) as error:
                normalize_and_validate_ir(self.one_block("bitShiftRight", [s, amount], s, names=names))
            self.assertIn("E_BLOCK_CONTROL_SIGNAL", {d.code for d in error.exception.diagnostics})

    def test_complex_memories(self):
        c, address, bit = fmt(8, complex=True), fmt(2, signed=False), fmt(1, signed=False)
        dual = [address, c, address, bit]
        inputs = {"x0": [1, 1], "x1_re": [5, 0], "x1_im": [-7, 0], "x2": [1, 0]}
        for kind, sources, count in (("ram", [address, c, bit], 1), ("simpleDualRAM", dual, 1), ("dualRAM", dual, 2)):
            names = [f"din_{i}" for i in range(len(sources) - 1)] + ["we"]
            module = self.one_block(kind, sources, None, names=names,
                                    outputs=[(f"dout_{i}", c) for i in range(count)])
            stimulus = inputs if kind == "ram" else {**inputs, "x2": [1, 1], "x3": [1, 0]}
            clocks = {name: values + values[-1:] for name, values in stimulus.items()}
            module, _ = normalize_and_validate_ir(module)
            response = internal_client().post("/api/simulate/batch", json={
                "module": module, "inputs": clocks, "clocks": 3, "samplePhase": "post_edge"})
            with self.subTest(kind=kind):
                self.assertEqual(response.status_code, 200, response.json)
                outputs = {f"y{i}_{part}": list(map(int, response.json["signals"][f"y{i}_{part}"]))
                           for i in range(count) for part in ("re", "im")}
                self.assertEqual([values[-1] for values in outputs.values()], [5, -7] * count)
                self.check_hardware(module, clocks, outputs)

    def test_design_names_and_empty_interfaces_export(self):
        for name in ("", "a-b", "\\esc", 'say "hi"', "a/b", "two\nlines", "3 GHz", "module"):
            module = self.one_block("negate", [fmt(8)], fmt(9))
            module["name"] = name
            self.check_hardware(module, {"x0": [5, -128]}, {"y0": [-5, 128]})
            with self.subTest(name=name), tempfile.TemporaryDirectory() as work:
                response = internal_client().post("/api/generate-hdl/", json={"module": module})
                self.assertEqual(response.status_code, 200, response.json)
                if RTL:
                    for index, file in enumerate(f for f in response.json["files"] if f["filename"].endswith(".v")):
                        path = Path(work) / f"{index}.v"
                        path.write_text(file["content"], encoding="utf-8")
                        subprocess.run(["iverilog", "-o", "/dev/null", path], check=True)
        g = GraphBuilder("closed", "", "")
        g.node("sink", "terminate", [g.node("value", "constant", [], fmt(8), params={"value": 3})], None, outputs=[])
        response = internal_client().post("/api/generate-hdl/", json={"module": g.module()})
        self.assertEqual(response.status_code, 200, response.json)

    def test_reordered_ports_keep_exact_values(self):
        s, bit = fmt(8), fmt(1, signed=False)
        inputs = {"x0": [0, 1], "x1": [11, 11], "x2": [22, 22]}
        module = self.one_block("muxN", [bit, s, s], s, params={"numInputs": 2}, names=["sel", "din_0", "din_1"])
        module["graph"]["nodes"][3]["data"]["inputPorts"].reverse()
        self.check_hardware(module, inputs, {"y0": [11, 22]})
        delay = self.one_block("delay", [s, bit], s, params={"useClockEnable": True}, names=["din_0", "enable"])
        delay["graph"]["nodes"][2]["data"]["inputPorts"].reverse()
        self.check_hardware(delay, {"x0": [5, 6, 7], "x1": [1, 0, 1]}, {"y0": [5, 5, 7]})

    def test_undeclared_parameter_lookup_is_an_error(self):
        from flow_compiler.block_contracts import parameter_value
        self.assertEqual(parameter_value({"id": "muxN", "params": []}, "numInputs"), 4)
        with self.assertRaises(KeyError):
            parameter_value({"id": "muxN", "params": []}, "inputs")

    def test_selector_must_reach_every_input(self):
        def module(kind, inputs, width):
            return self.one_block(kind, [fmt(width, signed=False), *[fmt(8)] * inputs], fmt(8),
                params={"numInputs": inputs}, names=["sel", *[f"din_{i}" for i in range(inputs)]])
        for kind in ("muxN", "multiportSwitch"):
            for inputs, width in [(2, 1), (3, 2), (4, 2), (5, 3), (16, 4), (2, 8)]:
                normalize_and_validate_ir(module(kind, inputs, width))
            for inputs, width in [(3, 1), (4, 1), (5, 2), (16, 3)]:
                with self.subTest(kind=kind, inputs=inputs), self.assertRaises(IRValidationError) as error:
                    normalize_and_validate_ir(module(kind, inputs, width))
                self.assertEqual([(d.port_id, d.code) for d in error.exception.diagnostics],
                                 [("sel", "E_BLOCK_SELECTOR_WIDTH")])

    @staticmethod
    def named_subsystem(block_id):
        """A two-input, two-output subsystem whose block ID may equal a primitive's."""
        a, b = fmt(8), fmt(8, 2)
        child = GraphBuilder("child", "", "")
        child.output(child.delay("state", child.node("a", "inPort", [], a), 1), "p")
        child.output(child.node("b", "inPort", [], b), "q")
        g = GraphBuilder("named_subsystem", "", "")
        sources = [g.node("x", "inPort", [], a), g.node("y", "inPort", [], b)]
        g.node("box", block_id, sources, None, outputs=[("dout_0", a), ("dout_1", b)])
        data = g.nodes[-1]["data"]
        data["graph"] = child.module()["graph"]
        for port, name in zip(data["inputPorts"], "ab"):
            port["boundaryRef"] = {"nodeId": name, "portId": "dout_0"}
        for port, name in zip(data["outputPorts"], "pq"):
            port["boundaryRef"] = {"nodeId": name, "portId": "din_0"}
        g.output(("box", "dout_0", a), "o0")
        g.output(("box", "dout_1", b), "o1")
        return g.module()

    def test_subsystem_may_share_a_primitive_block_id(self):
        from flow_compiler.block_contracts import get_block_contract_catalog
        inputs, expected = {"x": [1, -2], "y": [3, -4]}, {"o0": [1, -2], "o1": [3, -4]}
        self.check_hardware(self.named_subsystem("compare"), inputs, expected)
        for kind in get_block_contract_catalog()["blocks"]:
            with self.subTest(kind=kind):
                if kind not in {"inPort", "outPort"}:
                    response = internal_client().post("/api/generate-hdl/", json={"module": self.named_subsystem(kind)})
                    self.assertEqual(response.status_code, 200, response.json.get("error"))
                    continue
                with self.assertRaises(IRValidationError) as error:
                    normalize_and_validate_ir(self.named_subsystem(kind))
                self.assertIn(("box", "E_BLOCK_KIND_RESERVED"),
                              [(d.node_id, d.code) for d in error.exception.diagnostics])

    def test_incomplete_verilog_export_is_an_error(self):
        module = self.one_block("negate", [fmt(8)], fmt(9))
        header = "module one_block(x0);\n  input x0;\n"
        for name, verilog in {
            "empty": "",
            "comment only": "/* Generated by Yosys */\n",
            "different top": "module other(x0);\nendmodule\n",
            "similar top": "module one_block_2(x0);\nendmodule\n",
            "cut off": header,
            "cut off after a child": "module child(a);\nendmodule\n" + header,
        }.items():
            with self.subTest(name), mock.patch("flow_compiler.verilog.convert", return_value=verilog), \
                    self.assertLogs("app.routes.generate_hdl", "ERROR"):
                response = internal_client().post("/api/generate-hdl/", json={"module": module})
                self.assertEqual(response.status_code, 500)
                self.assertIs(response.json["success"], False)
                self.assertNotIn("files", response.json)
                self.assertEqual(response.json["diagnostics"][0]["code"], "E_VERILOG_CONVERSION")

    def test_design_names_that_are_not_python_names_export(self):
        from flow_compiler.graph_utils import sanitize_identifier
        for name in ("3 GHz", "none", "class", "when?", "phase_\u03b1"):
            with self.subTest(name=name):
                module = dict(self.one_block("negate", [fmt(8)], fmt(9)), name=name)
                response = internal_client().post("/api/generate-hdl/", json={"module": module})
                self.assertEqual(response.status_code, 200, response.json.get("error"))
                self.assertIn(sanitize_identifier(name) + ".v", [f["filename"] for f in response.json["files"]])

    def test_generated_python_reports_unsupported_targets(self):
        response = internal_client().post("/api/generate-hdl/", json={
            "module": self.one_block("negate", [fmt(8)], fmt(9))})
        source = next(f["content"] for f in response.json["files"] if f["filename"].endswith(".py"))
        with tempfile.TemporaryDirectory() as work:
            path = Path(work) / "one_block.py"
            path.write_text(source, encoding="utf-8")

            def run(target):
                return subprocess.run([sys.executable, path, target], capture_output=True, text=True)

            for target, text in (("verilog", "endmodule"), ("rtlil", "module")):
                result = run(target)
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertIn(text, result.stdout)
            result = run("vhdl")
            self.assertNotEqual(result.returncode, 0)
            self.assertIn("Unsupported target 'vhdl'", result.stderr)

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
        self.assertFalse(set(OLD_FIELDS) & set(port))
        self.check_hardware(module, {"x": [255, 128]}, {"y": [255, 128]})
        legacy = dict(g.module(), formatVersion=1)
        for node, width in zip(legacy["graph"]["nodes"], (8, 7)):
            for port in node["data"]["inputPorts"] + node["data"]["outputPorts"]:
                port.update(to_old_fields(port_format(port)), widthValue=width)
                del port["signal"]
        with self.assertRaises(IRValidationError) as error:
            normalize_and_validate_ir(legacy)
        self.assertEqual(error.exception.diagnostics[0].code, "E_EDGE_SIGNAL_MISMATCH")

    def test_descriptors_state_only_what_the_compiler_supports(self):
        def attempt(change):
            module = self.one_block("negate", [fmt(8, 2)], fmt(9, 2))
            for node in module["graph"]["nodes"]:
                for port in node["data"]["inputPorts"] + node["data"]["outputPorts"]:
                    change(port)
            try:
                return normalize_and_validate_ir(module)[0]
            except IRValidationError as error:
                return {item.code for item in error.diagnostics}

        self.assertIsInstance(attempt(lambda port: None), dict)
        for change, code in (
                (lambda port: port["signal"].update(clock="b"), "E_IR_PORT_INVALID"),
                (lambda port: port["signal"]["timing"].update(latency=3), "E_IR_PORT_INVALID"),
                (lambda port: port["signal"]["type"].update(complexity="quaternion"), "E_IR_PORT_INVALID"),
                (lambda port: port["signal"]["type"]["scalar"].update(kind="bool"), "E_IR_PORT_INVALID"),
                (lambda port: port["signal"]["type"]["scalar"].update(kind="integer"), "E_IR_PORT_INVALID"),
                (lambda port: port["signal"]["type"]["scalar"].pop("signed"), "E_IR_PORT_INVALID"),
                (lambda port: port["signal"]["type"]["scalar"].update(width=True), "E_IR_PORT_INVALID"),
                (lambda port: port["signal"]["type"].update(shape=[4]), "E_SIGNAL_SHAPE_UNSUPPORTED"),
                (lambda port: port.update(widthValue=7), "E_SIGNAL_DESCRIPTOR_MISMATCH")):
            self.assertIn(code, attempt(change))
        same = attempt(lambda port: port.update(to_old_fields(port_format(port))))
        self.assertEqual(same, attempt(lambda port: None))

    def test_formats_and_descriptors_convert_both_ways(self):
        for width in (1, 16, 600):
            for fraction in (0, 3, -2, width + 1):
                for signed, complex_, lanes in ((False, False, 1), (True, True, 3), (False, True, 1)):
                    form = fmt(width, fraction, signed, complex_, lanes)
                    self.assertEqual(signal_format(descriptor(form)), form)
                    self.assertEqual(from_old_fields(to_old_fields(form)), descriptor(form))
        for width in (16, 32, 64):
            form = fmt(width)._replace(kind="float")
            self.assertEqual(signal_format(from_old_fields(to_old_fields(form))), form)

    def test_old_fields_replace_a_valid_descriptor_beside_them(self):
        old = to_old_fields(fmt(12, 4))
        for signal in (None, descriptor(fmt(8))):
            self.assertEqual(upgraded_port({**old, "signal": signal}), {"signal": descriptor(fmt(12, 4))})
        for signal in ({}, {"type": {}}, {**descriptor(fmt(8)), "domain": "fast"}):
            with self.assertRaisesRegex(ValueError, "signal descriptor"):
                upgraded_port({**old, "signal": signal})
        self.assertEqual(upgraded_port({"widthValue": 9, "signal": descriptor(fmt(12, 4))})["signal"], descriptor(fmt(9, 4)))
        no_lanes = {**descriptor(fmt(8)), "timing": {}}
        with self.assertRaisesRegex(ValueError, "requires samplesPerCycle"):
            upgraded_port({"widthValue": 9, "signal": no_lanes})

    def test_deep_combinational_path(self):
        from flow_compiler.graph_analysis import combinational_cycles, topological_sort
        g = GraphBuilder("long_path", "", "")
        bit = fmt(1, signed=False)
        x = g.node("x", "inPort", [], bit)
        for index in range(1200):
            x = g.node(f"inv{index}", "logicalNot", [x], bit)
        g.output(x, "y")
        self.assertEqual(combinational_cycles(g.nodes, g.edges), [])
        self.assertEqual(topological_sort(g.nodes, g.edges), [node["id"] for node in g.nodes])

    def test_source_locations_survive_a_windows_path(self):
        from flow_compiler.hdl_generator.rtl_trace import trace_file
        path = "C:\\Temp\\flow-model-1\\model.py"
        block = '(* src = "C:\\\\Temp\\\\flow-model-1\\\\model.py:24" *)\nassign y = x;\n'
        content, trace = trace_file(block, {24: ("unit",)}, path, "scale.py", None, {})
        self.assertIn('src = "scale.py:24"', content)
        self.assertEqual([entry["path"] for entry in trace], [["unit"]])

    def test_indexed_graph_passes(self):
        from flow_compiler.hdl_generator import generate_validated_amaranth
        from flow_compiler.hdl_generator.rtl_trace import instance_paths
        from flow_compiler.probe_manifest import build_probe_manifest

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
