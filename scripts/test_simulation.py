"""Regression checks at the editor, hardware simulator and recording boundaries."""
import json
from pathlib import Path
import subprocess
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "flow-build/flowbuild"))
from app import internal_client
from flow_compiler.dsp_graphs import GraphBuilder
from flow_compiler.probe_manifest import build_probe_manifest
from flow_compiler.signals import fmt
from app.services.script_worker import execute


def circuit(width=64, sequential=True, signed=False):
    graph = GraphBuilder("capture", "Capture test", "")
    shape = fmt(width, signed=signed)
    source = graph.node("x", "inPort", [], shape)
    if sequential:
        source = graph.node("total", "accumulator", [source], shape,
                            params={"initialValue": 0, "useClockEnable": False, "useLocalReset": False})
    graph.output(source, "y")
    return graph.module()


def vcd_samples(content, pin):
    """Decode unsigned pins at each declared timestamp, including same-time changes."""
    lines = content.splitlines()
    assert "$timescale 1 fs $end" in lines
    timing = json.loads(lines[0].removeprefix("$comment flow-timing ").removesuffix(" $end"))
    key = next(line.split()[3] for line in lines if line.startswith("$var ") and line.split()[4] == pin)
    events = []
    for line in lines:
        if line.startswith("#"):
            timestamp = int(line[1:])
        elif line.startswith("b") and line.split()[1] == key:
            events.append((timestamp, int(line.split()[0][1:], 2)))
        elif line[1:] == key and line[0] in "01":
            events.append((timestamp, int(line[0])))
    times = [int(timing["firstSampleFs"]) + i * int(timing["sampleIntervalFs"]) for i in range(timing["sampleCount"])]
    return [next(value for time, value in reversed(events) if time <= sample) for sample in times]


class Simulation(unittest.TestCase):
    def setUp(self):
        self.client = internal_client()

    def simulate(self, endpoint, module, status=200, **options):
        reply = self.client.post("/api/simulate/" + endpoint, json={"module": module, **options})
        self.assertEqual(reply.status_code, status, reply.get_data(as_text=True)[:500])
        return reply.json

    def test_javascript_roundtrip(self):
        module = circuit(signed=True)
        n = 2**53 - 1
        values = [n, 2, -n]
        controls = {"integerEncoding": "decimal-string"}
        batch = self.simulate("batch", module, inputs={"x": values}, **controls)
        expected = [str(n), str(n + 2), "2"]
        self.assertEqual(batch["signals"]["y"], expected)
        experiment = self.simulate("experiment", module, inputs={"x": values}, capture="ports")
        self.assertEqual(experiment["signals"]["y"], expected)
        observed = []
        for value in values:
            reply = self.simulate("amaranth", module, inputs={"x": value}, **controls)
            raw = subprocess.check_output(["node", "-e", """
                const reply = JSON.parse(require('node:fs').readFileSync(0, 'utf8'))
                process.stdout.write(JSON.stringify(reply))
            """], input=json.dumps(reply), text=True)
            parsed = json.loads(raw)
            controls["sessionState"] = parsed["sessionState"]
            observed.append(parsed["steps"][-1]["signals"]["y"])
        self.assertEqual(observed, expected)
        self.assertEqual(controls["sessionState"]["version"], 2)

    def test_exact_session_is_complete_and_revision_bound(self):
        module = circuit()
        state = self.simulate("amaranth", module, inputs={"x": 3})["sessionState"]
        self.assertEqual(list(state["values"].values()), ["3"])
        key = next(iter(state["values"]))
        for values in ({}, {"wrong": "0"}, {key: "01"}, {key: "-1"}, {key: str(2**64)}):
            self.simulate("amaranth", module, 422, sessionState={**state, "values": values})
        self.simulate("amaranth", circuit(32), 422, sessionState=state)
        # Existing register-only clients can resume their last v1 state.
        old = {"format": "flow-sim-state", "version": 1, "values": {key: 3}}
        reply = self.simulate("amaranth", module, inputs={"x": 4}, sessionState=old)
        self.assertEqual(reply["steps"][-1]["signals"]["y"], 7)

    def test_vcd_matches_signals(self):
        for sequential in (True, False):
            for phase in ("post_edge", "pre_edge"):
                with self.subTest(sequential=sequential, phase=phase):
                    result = self.simulate("batch", circuit(8, sequential), inputs={"x": [2, 4, 3]},
                                           controls={"reset": [False, True, False]}, samplePhase=phase, vcd=True)
                    for name in (["x", "y", "rst"] if sequential else ["x", "y"]):
                        self.assertEqual(vcd_samples(result["vcd"]["content"], name), result["signals"][name], name)

    def test_selected_trace_and_chunked_steps(self):
        module = circuit()
        y = next(p["id"] for p in build_probe_manifest(module) if p["runtimeName"] == "y")
        vectors = {"x": [2, 4, 3]}
        batch = self.simulate("batch", module, inputs=vectors, probes=[y], samplePhase="pre_edge")
        self.assertEqual(batch["signals"], {"y": [0, 2, 6]})
        self.assertEqual(batch["probeValues"], {y: [0, 2, 6]})
        chunk = self.simulate("amaranth", module, inputVectors=vectors, clocks=3, probes=[y])
        self.assertEqual([s["phase"] for s in chunk["steps"]], ["pre_edge"] * 3 + ["post_edge"])
        self.assertEqual(chunk["steps"][0]["signals"], {"y": 0})
        self.assertEqual([s["signals"]["y"] for s in chunk["steps"]], [0, 2, 6, 9])
        self.assertEqual(chunk["steps"][-2]["signals"]["x"], 3)
        resumed = self.simulate("amaranth", module, inputs={"x": 1}, sessionState=chunk["sessionState"])
        self.assertEqual(resumed["steps"][-1]["signals"]["y"], 10)

    def test_physical_drives_are_inputs_and_fit_the_port(self):
        module = circuit(8)
        for name, value in (("typo", 1), ("y", 1), ("x", 256), ("x", None), ("x", -1), ("x", 0.5)):
            with self.subTest(name=name, value=value):
                self.simulate("batch", module, 422, inputs={name: [value]})
                self.simulate("amaranth", module, 422, inputs={name: value})
        held = self.simulate("batch", module, inputs={"x": [2]}, clocks=3)
        self.assertEqual(held["signals"]["y"], [2, 4, 6])
        self.assertEqual(self.simulate("batch", module, inputs={}, clocks=2)["signals"]["y"], [0, 0])

    def test_legacy_metadata_and_user_tracebacks(self):
        module = circuit(16, sequential=False)
        result = execute({"module": module, "legacy": True, "script":
            "import decimal, datetime\ninputs={'x':[1]}\n"
            "def verify(s): return {'gain': decimal.Decimal('0.5'), 'day': datetime.date(2026, 1, 2)}"})
        self.assertTrue(result["pass"], result["error"])
        self.assertEqual(result["metadata"]["gain"], "0.5")
        self.assertEqual(result["interpreted"], {})
        self.assertEqual(len(result["captures"]), 1)
        result = execute({"module": module, "script": "sim.simulate({'x':[99999]})"})
        self.assertRegex(result["error"], "Sample 99999 outside")
        self.assertNotIn("direct cause", result["error"])

    def test_legacy_worker_validates_and_captures_without_float_conversion(self):
        module = circuit()
        def legacy(script):
            return execute({"module": module, "script": script, "legacy": True})
        self.assertFalse(legacy("inputs={'typo':[1]}")["pass"])
        result = legacy("inputs={'x':[9007199254740993,2]}\ndef verify(s): assert s['y'][0] == 9007199254740993")
        self.assertTrue(result["pass"], result.get("error"))
        self.assertEqual(result["captures"][0]["signals"]["y"], ["9007199254740993", "9007199254740995"])
        self.assertEqual(vcd_samples(result["vcd"]["content"], "x"), [9007199254740993, 2])
        editor = execute({"module": module, "script": "inputs={'x':[9007199254740993]}",
                          "legacy": True, "integerEncoding": "decimal-string"})
        self.assertEqual(editor["captures"][0]["signals"]["y"], ["9007199254740993"])
        self.assertEqual(editor["stimulus"]["x"], ["9007199254740993"])


if __name__ == "__main__":
    unittest.main()
