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



class Contracts(unittest.TestCase):
    def test_lowerings(self):
        from app.services.block_contracts import get_block_contract_catalog
        from app.services.hdl_generator.amaranth_generator import resolve_lowering, COMPONENTS, WHOLE_BLOCKS
        used = set()
        for kind, contract in get_block_contract_catalog()['blocks'].items():
            if contract['status'] in ('boundary','hierarchy','experimental'):
                continue
            lower, _ = resolve_lowering(kind)
            self.assertTrue(callable(lower), kind)
            used.add(contract['implementation']['lowering'])
        self.assertEqual(used, set(COMPONENTS) | set(WHOLE_BLOCKS))

    def test_complex_interfaces(self):
        from app.services.library_generators import expand_library
        client = internal_client()
        for name, params, inputs, outputs in [
            ('fft', {'points':4}, ['x_re','x_im','sync'], ['y']),
            ('fft', {'points':4,'outputOrder':'bit_reversed'}, ['x_re','x_im','sync'], ['y']),
            ('lms', {'complex':True,'taps':2}, ['x_re','x_im','d_re','d_im'], ['y','e','w0_out','w1_out'])
        ]:
            samples = {pin:[(i+1)*n if pin != 'sync' else 0 for n in range(20)] for i,pin in enumerate(inputs)}
            samples['enable'] = [1]*20
            def run(options):
                module = expand_library({'generatorId':'flow.'+name,'generatorVersion':'1.0.0',
                                         'parameters':{**params,**options}})['module']
                response = client.post('/api/simulate/batch', json=dict(module=module, inputs=samples))
                self.assertEqual(response.status_code, 200, response.json.get('error'))
                return response.json['signals']
            split, grouped = run({}), run({'splitOutput':False})
            for pin in outputs:
                for part in ['_re','_im']:
                    key = pin.replace('_out',part+'_out') if pin.endswith('_out') else pin+part
                    self.assertEqual(split[key], grouped[pin+part])

    def test_editor_parity(self):
        import subprocess
        from app.services.ir_schema import _canonical_from_legacy
        from app.services.type_inference import infer_binary_arithmetic
        from app.services.hdl_generator.graph_utils import sanitize_identifier
        fixtures = json.loads(subprocess.check_output(['node', str(ROOT/'scripts/primitive_cases.mjs'), '--contracts']))
        for name, expected in fixtures['names']:
            self.assertEqual(sanitize_identifier(name), expected)
        for fixture in fixtures['arithmetic']:
            op = 'multiply' if fixture['id'] == 'multiplier' else 'add'
            expected = infer_binary_arithmetic(op, *map(_canonical_from_legacy,fixture['inputs']))
            self.assertEqual(expected, fixture['output'], fixture['id'])


class VectorTiming(unittest.TestCase):
    def setUp(self):
        self.client = internal_client()
        self.module = json.loads((ROOT / 'flow-hdl/public/coreModules/boxcar_moving_sum.json').read_text())
        self.samples = [2, 4, 3, 6, 1, 0, 8, 7, 9, 5]

    def simulate(self, endpoint, **options):
        response = self.client.post('/api/simulate/' + endpoint, json=dict(module=self.module, **options))
        self.assertEqual(response.status_code, 200, response.json.get('error'))
        return response.json

    def test_generated_labels_are_one_line(self):
        from app.services.hdl_generator import generate_amaranth
        self.module["name"] = "Moving\nSum"
        window = next(n for n in self.module["graph"]["nodes"] if n["id"] == "window")
        window["data"]["name"] = "Sample\r\nWindow"
        source, *_ = generate_amaranth(self.module, simulation_mode=True)
        self.assertIn("# Module: Moving Sum", source)
        self.assertIn("# Sample Window", source)
        compile(source, "<generated>", "exec")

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

    def test_interactive_cache(self):
        from app.routes.simulate import _cached_model
        _cached_model.cache_clear()
        first = self.simulate('amaranth', inputs={'x':7}, clocks=1)
        fresh = self.simulate('amaranth', inputs={'x':2}, clocks=1)
        resumed = self.simulate('amaranth', inputs={'x':2}, clocks=1, sessionState=first['sessionState'])
        self.assertEqual(fresh['steps'][0]['signals']['y'], 0)
        self.assertEqual(resumed['steps'][0]['signals']['y'], 7)
        self.assertEqual(_cached_model.cache_info().hits, 2)
        self.module['graph']['edges'][0]['data'] = {'wireName':'renamed'}
        self.simulate('amaranth', inputs={}, clocks=0)
        self.assertEqual(_cached_model.cache_info().misses, 2)
        for i in range(5):
            self.module['name'] = 'example_' + str(i)
            self.simulate('amaranth', inputs={}, clocks=0)
        self.assertEqual(_cached_model.cache_info().currsize, 4)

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
