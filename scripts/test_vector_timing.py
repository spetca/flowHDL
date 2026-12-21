"""Check sample order against the generated hardware, including register feedback."""
import json
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'flow-build/flowbuild'))
from app import create_app


class VectorTiming(unittest.TestCase):
    def setUp(self):
        self.client = create_app().test_client()
        self.module = json.loads((ROOT / 'flow-hdl/public/coreModules/boxcar_moving_sum.json').read_text())
        self.samples = [2, 4, 3, 6, 1, 0, 8, 7, 9, 5]

    def simulate(self, endpoint, **options):
        response = self.client.post('/api/simulate/' + endpoint, json=dict(module=self.module, **options))
        self.assertEqual(response.status_code, 200, response.json.get('error'))
        return response.json

    def test_compact_capture(self):
        from app.routes.scripts import execute_worker
        result, status = execute_worker({"module": self.module, "script": """
full = sim.simulate({"x": [2, 4, 3]})
compact = sim.simulate({"x": [2, 4, 3]}, capture="ports", vcd=False)
assert full["y"].raw_real == compact["y"].raw_real
"""})
        self.assertEqual(status, 200, result.get("error"))
        self.assertTrue(result["pass"], result.get("error"))
        full, compact = result["captures"]
        self.assertIn("vcd", full)
        self.assertNotIn("vcd", compact)
        self.assertEqual(set(compact["signals"]), {"x", "y"})
        self.assertGreater(len(full["signals"]), len(compact["signals"]))
        for name, values in compact["signals"].items():
            self.assertEqual(values, full["signals"][name])

    def test_unit_delay(self):
        graph = self.module["graph"]
        ports = {n["id"]: n for n in graph["nodes"]}
        delay = ports["window"]["data"]
        delay["params"][0]["value"] = 1
        delay["timing"]["latency"] = 1
        for boundary, internal in (("outputPorts", "inputPorts"), ("inputPorts", "outputPorts")):
            port = ports["x" if boundary == "outputPorts" else "y"]["data"][boundary][0]
            port.update(delay[internal][0], id=port["id"], name=port["name"])
        graph["nodes"] = [ports[key] for key in ("x", "window", "y")]
        graph["edges"] = [
            dict(graph["edges"][0], target="window"),
            dict(graph["edges"][-1], source="window"),
        ]
        inputs = {"x": [2, 4, -3, 6, 1, 0]}
        batch = self.simulate("batch", inputs=inputs, samplePhase="pre_edge")
        self.assertEqual(batch["signals"]["y"], [0, 2, 4, -3, 6, 1])
        self.assertEqual(self.simulate("batch", inputs=inputs)["signals"]["y"], inputs["x"])

    def test_step_batch_and_default_phase(self):
        batch = self.simulate('batch', inputs={'x': self.samples}, samplePhase='pre_edge', vcd=True)
        legacy = self.simulate('batch', inputs={'x': self.samples})
        self.assertEqual(batch['samplePhase'], 'pre_edge')
        self.assertEqual(legacy['samplePhase'], 'post_edge')
        self.assertIn('"samplePhase":"pre_edge"', batch['vcd']['content'])
        state = {}
        for i, value in enumerate(self.samples):
            result = self.simulate('amaranth', inputs={'x': value}, clocks=1, **state)
            state = {'sessionState': result['sessionState']}
            before, after = result['steps']
            for name in ('x', 'window_dout_0', 'y'):
                self.assertEqual(batch['signals'][name][i], before['signals'][name])
                self.assertEqual(legacy['signals'][name][i], after['signals'][name])
            self.assertEqual(before['signals']['x'], value)
            self.assertEqual(before['signals']['window_dout_0'], self.samples[i-8] if i >= 8 else 0)
            self.assertEqual(before['signals']['y'], sum(self.samples[max(0,i-8):i]))


if __name__ == '__main__':
    unittest.main()
