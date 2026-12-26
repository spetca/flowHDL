"""Assertion blocks stop a simulation on the first clock where their condition is false."""
import json
from pathlib import Path
import random
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "flow-build/flowbuild"))
from app import internal_client
from flow_runtime.script_worker import execute
from flow_compiler import HardwareFault, IRValidationError, compile_design, simulate_batch, simulate_experiment, simulate_steps
from flow_compiler.__main__ import main
from flow_compiler.dsp_graphs import GraphBuilder
from flow_compiler.signals import fmt, port_format
from test_alignment import wrap

BIT = fmt(1, signed=False)


def design(conditions, *, clocked=True, nested=False):
    """Conditions are (name, format, enabled, message). Each has its own inputs."""
    graph = GraphBuilder("checked", "", "")
    for name, shape, enabled, message in conditions:
        sources = [graph.node(name, "inPort", [], shape)] + ([graph.node(name + "_en", "inPort", [], BIT)] if enabled else [])
        graph.node("check_" + name, "assertion", sources, None, input_names=["din_0", "enable"][:len(sources)],
                   params={"message": message, "useClockEnable": enabled})
        graph.output(graph.delay("z_" + name, sources[0], 1) if clocked else sources[0], "y_" + name)
    return wrap(graph, "core") if nested else graph


class Assertions(unittest.TestCase):
    def fault(self, run, *arguments, **options):
        with self.assertRaises(HardwareFault) as raised:
            run(*arguments, **options)
        return raised.exception.diagnostics

    def test_the_first_false_condition_stops_the_run(self):
        rng = random.Random(73)
        passed = 0
        for number in range(80):
            clocked, nested = number % 3 > 0, number % 2 > 0
            conditions, inputs, samples = [], {}, {}
            resets = [clocked and rng.random() < .2 for _ in range(12)]
            for index in range(rng.randint(1, 3)):
                lanes = 1 if nested else rng.choice([1, 2])
                shape = fmt(8 if nested else rng.choice([1, 4, 70]), signed=rng.random() < .5, lanes=lanes)
                enabled = rng.random() < .5 and not nested
                name = f"c{index}"
                conditions.append((name, shape, enabled, ""))
                low = -1 if shape.signed else 1
                rows = [[low if rng.random() < .96 else 0 for _ in range(12)] for _ in range(lanes)]
                samples[name] = [all(row[clock] for row in rows) for clock in range(12)]
                inputs |= {name + (f"_{lane}" if lanes > 1 else ""): row for lane, row in enumerate(rows)}
                if enabled:
                    inputs[name + "_en"] = gate = [rng.randint(0, 1) for _ in range(12)]
                    samples[name] = [ok or not on for ok, on in zip(samples[name], gate)]
            expected = next(([(clock + 1, name) for name, row in samples.items() if not row[clock]]
                             for clock in range(12) if not resets[clock] and not all(row[clock] for row in samples.values())), [])
            request = {"module": design(conditions, clocked=clocked, nested=nested).module(), "inputs": inputs,
                       "samplePhase": rng.choice(["pre_edge", "post_edge"]),
                       "controls": {"reset": resets if clocked else []}}
            if not expected:
                passed += 1
                self.assertEqual(simulate_batch(request)["clocks"], 12)
                continue
            found = self.fault(simulate_batch, request)
            self.assertEqual(sorted((item["clock"], item["node_id"]) for item in found),
                             [(clock, "check_" + name) for clock, name in expected])
            self.assertTrue(all(item["node_path"][:-1] == ["core"] * nested for item in found))
            self.assertIn(f"at clock {expected[0][0]} (sample index {expected[0][0] - 1})", found[0]["message"])
        self.assertTrue(5 < passed < 75)

    def test_every_way_to_simulate(self):
        module = design([("ok", BIT, False, "must stay high")]).module()
        inputs = {"ok": [1, 1, 0, 1]}
        client = internal_client()
        answers = [client.post("/api/simulate/" + path, json={"module": module, **body}) for path, body in (
            ("batch", {"inputs": inputs}), ("experiment", {"inputs": inputs, "units": "raw"}),
            ("amaranth", {"inputVectors": inputs, "clocks": 4}))]
        for answer in answers:
            self.assertEqual(answer.status_code, 422)
            item, = answer.json["diagnostics"]
            self.assertEqual((item["code"], item["clock"], item["node_path"]), ("E_ASSERTION", 3, ["check_ok"]))
            self.assertTrue(item["message"].endswith("must stay high"))
        self.assertEqual(self.fault(simulate_experiment, {"module": module, "inputs": inputs, "units": "raw", "vcd": True})[0]["clock"], 3)
        # Stepping resumes from the state before the failure, and looking at a design is not a clock.
        steps = simulate_steps({"module": module, "inputs": {"ok": 1}})
        held = {"module": module, "inputs": {"ok": 0}, "sessionState": steps["sessionState"]}
        self.assertEqual(self.fault(simulate_steps, held)[0]["clock"], 1)
        later, = self.fault(simulate_steps, {**held, "elapsedClocks": 6})
        self.assertEqual((later["clock"], later["message"]), (7, "Assertion 'check_ok' failed at clock 7 (sample index 6): must stay high"))
        looking = {"module": design([("ok", BIT, False, "")], clocked=False).module(), "inputs": {"ok": 0}}
        self.assertTrue(simulate_steps({**looking, "clocks": 0})["success"])
        self.fault(simulate_steps, looking)
        self.assertTrue(simulate_steps({**held, "clocks": 0})["success"])
        self.assertTrue(simulate_steps({**held, "reset": True})["success"])

    def test_a_testbench_reports_a_failed_check(self):
        module = design([("ok", BIT, False, "")]).module()
        for legacy, script in ((True, "inputs = {'ok': [1, 0]}"), (False, "sim.simulate({'ok': [1, 0]}, units='raw')")):
            result = execute({"module": module, "script": script, "legacy": legacy})
            self.assertEqual((result["pass"], result["failureKind"]), (False, "assertion"), result["error"])
            self.assertIn("Assertion 'check_ok' failed at clock 2", result["error"])

    def test_names_of_wires_and_instances(self):
        graph = design([("ok", BIT, False, "")])
        x = graph.node("x", "inPort", [], fmt(4))
        graph.output(graph.node("n", "negate", [x], fmt(5)), "q")
        graph.edges[-1]["data"] = {"wireName": "_assertion_check_ok"}
        run = simulate_batch({"module": graph.module(), "inputs": {"ok": [1, 1], "x": [3, -8]}})
        self.assertEqual(run["signals"]["_assertion_check_ok"], [-3, 8])
        module = design([("ok", BIT, False, "")], nested=True).module()
        module["graph"]["nodes"][0]["data"]["name"] = "left"
        item, = self.fault(simulate_batch, {"module": module, "inputs": {"ok": [0]}})
        self.assertIn("Assertion 'left/check_ok' failed", item["message"])
        module["graph"]["nodes"][1]["data"]["name"] = "_assertions"
        with self.assertRaises(IRValidationError):
            compile_design(module)

    def test_command_line(self):
        with tempfile.TemporaryDirectory() as folder:
            folder = Path(folder)
            (folder / "d.json").write_text(json.dumps(design([("ok", BIT, False, "")]).module()), encoding="utf-8")
            for samples, status in (([1, 1], 0), ([1, 0], 1)):
                (folder / "i.json").write_text(json.dumps({"ok": samples}), encoding="utf-8")
                self.assertEqual(main(["simulate", str(folder / "d.json"), "--inputs", str(folder / "i.json"),
                                       "-o", str(folder / "o.json")]), status)

    def test_exported_hardware_has_no_check(self):
        for clocked in (True, False):
            graph = design([("ok", fmt(4), True, "text")], clocked=clocked)
            checked = compile_design(graph.module())
            for node in list(graph.nodes):
                if node["data"]["id"] == "assertion":
                    graph.nodes.remove(node)
                    for index, port in enumerate(node["data"]["inputPorts"]):
                        sink = graph.node(f"sink{index}", "terminate", [(port["id"], "dout_0", port_format(port))], None)
                        graph.edges.pop()
                        edge = next(edge for edge in graph.edges if edge["target"] == node["id"] and edge["targetHandle"] == port["id"])
                        edge["target"], edge["targetHandle"] = sink[0], "din_0"
                        graph.nodes[-1]["data"]["inputPorts"] = [{**port, "id": "din_0"}]
            plain = compile_design(graph.module())

            def verilog(design):
                text = next(file["content"] for file in design.files if file["filename"].endswith(".v"))
                # The input nets keep a readable name, which is no hardware.
                return sorted(line for line in text.splitlines() if not any(word in line for word in ("(* src", "check_ok", "sink")))
            self.assertEqual(verilog(checked), verilog(plain))
            self.assertNotIn("_assertion", checked.files[0]["content"])

    def test_any_message_and_name(self):
        for text in ('"', "'\\", "a\nb", "{x}", "é漢", "\"\"\"); import os"):
            graph = design([("ok", BIT, False, text)])
            graph.nodes[1]["data"]["name"] = text
            item, = self.fault(simulate_batch, {"module": graph.module(), "inputs": {"ok": [0]}})
            self.assertEqual(item["message"], f"Assertion '{text}' failed at clock 1 (sample index 0): {text}")

    def test_wrong_connections_are_rejected(self):
        with self.assertRaises(IRValidationError):
            compile_design(design([("ok", fmt(8, complex=True), False, "")]).module())


if __name__ == "__main__":
    unittest.main()
