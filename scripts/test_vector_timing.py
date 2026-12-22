"""Check sample order against the generated hardware, including register feedback."""
import json
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'flow-build/flowbuild'))
from app import create_app, internal_client


class SessionBoundary(unittest.TestCase):
    def test_permissions(self):
        token = 'a' * 64
        client = create_app(token).test_client()
        auth = {'Authorization': 'Bearer ' + token}
        url = '/api/scripts/run'
        self.assertEqual(client.get('/health/').status_code, 401)
        self.assertEqual(client.post(url, json={}).status_code, 401)
        self.assertEqual(client.post(url, headers={'Authorization':'Bearer wrong'}).status_code, 401)
        foreign = {**auth, 'Origin':'https://example.invalid'}
        self.assertEqual(client.post(url, headers=foreign).status_code, 403)
        self.assertNotIn('Access-Control-Allow-Origin', client.options(url, headers=foreign).headers)
        self.assertEqual(client.options(url, headers={'Origin':'null'}).headers['Access-Control-Allow-Origin'], 'null')
        self.assertEqual(client.get('/health/', headers=auth).status_code, 200)
        for route in ['testbench', 'run_test']:
            self.assertEqual(client.post('/api/simulate/'+route, headers=auth).status_code, 404)

    def test_worker_deadline(self):
        from app.routes.scripts import execute_worker
        _, status = execute_worker({}, timeout=0.001)
        self.assertEqual(status, 408)



class VectorTiming(unittest.TestCase):
    def setUp(self):
        self.client = internal_client()
        self.module = json.loads((ROOT / 'flow-hdl/public/coreModules/boxcar_moving_sum.json').read_text())
        self.samples = [2, 4, 3, 6, 1, 0, 8, 7, 9, 5]

    def simulate(self, endpoint, **options):
        response = self.client.post('/api/simulate/' + endpoint, json=dict(module=self.module, **options))
        self.assertEqual(response.status_code, 200, response.json.get('error'))
        return response.json

    def test_signal_identity(self):
        from app.services.ir_schema import normalize_and_validate_ir, IRValidationError
        edges = self.module['graph']['edges']
        first = next(e for e in edges if e['source'] == 'window')
        other = next(e for e in edges if e['source'] != 'window')
        for label in ('m', 'self', 'Signal', 'platform', 'Mux', 'Cat'):
            first['data'] = {'wireName': label}
            with self.assertRaisesRegex(IRValidationError, 'reserved'):
                normalize_and_validate_ir(self.module)
        first['data'] = {'wireName':'foo-bar'}
        other['data'] = {'wireName':'foo_bar'}
        with self.assertRaisesRegex(IRValidationError, 'also belongs'):
            normalize_and_validate_ir(self.module)
        other['data'] = {}
        result = self.simulate('batch', inputs={'x':self.samples}, samplePhase='pre_edge')
        self.assertEqual(result['signals']['foo_bar'], [0]*8+[2,4])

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
