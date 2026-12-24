"""Check sample order against the generated hardware, including register feedback."""
from copy import deepcopy
import json
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'flow-build/flowbuild'))
from app import create_app, internal_client
from flow_compiler.signals import port_format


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



class FrequencyTranslator(unittest.TestCase):
    def test_first_pair_and_quadrant_changes(self):
        module = json.loads((ROOT / 'flow-hdl/public/coreModules/frequency_translator.json').read_text())
        # Offset starts at +90 degrees. Each tuning word applies to the next sample.
        inputs = dict(x_re=[7, 9, 4, 0, 0, 0], x_im=[2, 7, -1, 0, 0, 0],
                      phase_offset=[1 << 30]*6, tuning=[1 << 30]*6)
        expected = dict(align_x_dout_0_re=[7, 9, 4], align_x_dout_0_im=[2, 7, -1],
                        lo_re=[0, -32767, 0], lo_im=[32767, 0, -32767],
                        y_re=[-2*32767, -9*32767, -32767], y_im=[7*32767, -7*32767, -4*32767])
        for phase, first in [('pre_edge', 3), ('post_edge', 2)]:
            response = internal_client().post('/api/simulate/batch', json={
                'module': module, 'inputs': inputs, 'samplePhase': phase})
            self.assertEqual(response.status_code, 200)
            signals = response.get_json()['signals']
            for name, samples in expected.items():
                self.assertEqual(signals[name][:first+3], [0]*first + samples, (phase, name))


class Contracts(unittest.TestCase):
    def test_lowerings(self):
        from flow_compiler.block_contracts import get_block_contract_catalog
        from flow_compiler.hdl_generator.lowerings import LOWERINGS, lowering_of
        used = set()
        for kind, contract in get_block_contract_catalog()['blocks'].items():
            if contract['status'] in ('boundary','hierarchy','experimental'):
                continue
            self.assertTrue(callable(lowering_of(kind).generate), kind)
            used.add(contract['implementation']['lowering'])
        self.assertEqual(used, set(LOWERINGS))

    def test_new_block(self):
        """A catalog entry and one function are all that the compiler needs to support another block."""
        from flow_compiler.block_contracts import get_block_contract_catalog
        from flow_compiler.dsp_graphs import GraphBuilder
        from flow_compiler.hdl_generator import lowerings
        from flow_compiler.signals import fmt
        from flow_compiler.simulation import simulate_batch

        blocks = get_block_contract_catalog()['blocks']
        entry = deepcopy(blocks['logicalXor'])
        entry.update(displayName='XNOR', implementation={**entry['implementation'], 'lowering': 'test_xnor'})
        with patch.dict(blocks, testXnor=entry), patch.dict(lowerings.LOWERINGS):
            @lowerings.lowers('test_xnor')
            def xnor(node, signal_map, nets):
                left, right = (signal_map[node['id'], port['id']] for port in node['data']['inputPorts'])
                return [f"m.d.comb += {nets[node['id'], 'dout_0']}.eq(~({left} ^ {right}))"]

            byte = fmt(8, signed=False)
            graph = GraphBuilder('xnor', 'XNOR', 'test')
            a, b = graph.node('a', 'inPort', [], byte), graph.node('b', 'inPort', [], byte)
            graph.output(graph.node('same', 'testXnor', [a, b], byte), 'y')
            result = simulate_batch({'module': graph.module(), 'clocks': 2, 'inputs': {'a': [0b1100, 255], 'b': [0b1010, 0]}})
            self.assertEqual([int(value) for value in result['signals']['y']], [249, 0])
            with self.assertRaisesRegex(ValueError, 'Two lowerings'):
                lowerings.lowers('test_xnor')(xnor)

    def test_complex_interfaces(self):
        from flow_compiler.library_generators import expand_library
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
        from flow_compiler.graph_utils import sanitize_identifier
        fixtures = json.loads(subprocess.check_output(['node', str(ROOT/'scripts/primitive_cases.mjs'), '--contracts']))
        for name, expected in fixtures['names']:
            self.assertEqual(sanitize_identifier(name), expected)


class PipelineTiming(unittest.TestCase):
    def run_graph(self, name, params, inputs):
        from flow_compiler.library_generators import expand_library
        result = expand_library(dict(generatorId='flow.' + name, generatorVersion='1.0.0', parameters=params))
        module = result['module']
        response = internal_client().post('/api/simulate/batch', json=dict(module=module, inputs=inputs))
        self.assertEqual(response.status_code, 200, response.json.get('error'))
        return module['graph'], response.json['signals']

    def test_counter_width_and_limit(self):
        from flow_compiler.library_generators import expand_library
        for mode in ('stop_counter', 'rollover_counter'):
            for width, limit in [(1, -1), (2, -1), (4, 9), (8, -1), (64, 3), (3, 0)]:
                last = (1 << width) - 1 if limit == -1 else limit
                inputs = {'enable': [1]*last + [0, 1, 0, 1], 'reset': [0]*last + [0, 0, 1, 0]}
                graph, out = self.run_graph(mode, dict(width=width, terminalCount=limit), inputs)
                count = list(range(1, last+1)) + [last, last if mode=='stop_counter' else 0, 0, min(last, 1)]
                self.assertEqual(out['count'], count)
                self.assertEqual(out['terminal'], [int(v == last) for v in count])
                port = next(n for n in graph['nodes'] if n['id']=='count')['data']['inputPorts'][0]
                self.assertEqual(port_format(port).width, width)
            for params in [dict(width=0), dict(width=65), dict(width=2, terminalCount=4)]:
                with self.assertRaises(ValueError):
                    expand_library(dict(generatorId='flow.'+mode, generatorVersion='1.0.0', parameters=params))

    def test_bundled_delays(self):
        from flow_compiler.library_generators import GENERATORS

        def inspect(module):
            link = module.get('libraryLink', {})
            if link.get('generator') and link['state'] == 'linked':
                gen = link['generator']
                info = GENERATORS[gen['id'], gen['version']].summarize(gen['parameters'], module)
                latency = info.get('latency', info.get('latencyToFirstOutput'))
                if type(latency) is int:
                    self.assertEqual(module['graph'].get('dataLatency'), latency, module['name'])
            for node in module['graph']['nodes']:
                if 'graph' in node['data']:
                    inspect(node['data'])

        for path in (ROOT/'flow-hdl/public/coreModules').glob('*.json'):
            inspect(json.loads(path.read_text(encoding='utf-8')))

    def test_clock_enabled_fft(self):
        for order in ['natural', 'bit_reversed']:
            for pipelined in (False, True):
                enable = [int(i % 5 != 2) for i in range(48)]
                graph, signals = self.run_graph('fft', dict(points=8, outputOrder=order, pipelined=pipelined),
                    dict(enable=enable, x_re=[1000]+[0]*47, x_im=[0]*48, sync=[1]+[0]*47))
                first = signals['valid'].index(1)
                self.assertEqual(sum(enable[:first+1]), graph['dataLatency'])
                self.assertEqual(signals['index'][first], 0)
                self.assertEqual(signals['y_re'][first], 125)

    def test_delayed_updates(self):
        from flow_compiler.lms_model import lms_model, complex_lms_model
        from random import Random
        rng = Random(41)
        for complex_data in (False, True):
            for variant in ('lms', 'nlms'):
                enabled = [int(i % 7 != 2) for i in range(144)]
                names = ['x_re','x_im','d_re','d_im'] if complex_data else ['x','d']
                inputs = {k:[rng.randrange(-120,120) for _ in enabled] for k in names}
                graph, signals = self.run_graph('lms',
                    dict(variant=variant, complex=complex_data, taps=2, dataBits=8, weightBits=12,
                         pipelined=True, epsilonBits=6), dict(inputs, enable=enabled))
                accepted = [[v for v, fire in zip(samples, enabled) if fire] for samples in inputs.values()]
                model = complex_lms_model if complex_data else lms_model
                traces = model(*accepted, taps=2, data_bits=8, weight_bits=12, variant=variant,
                               epsilon_bits=6, gradient_delay=graph['gradientDelay'])
                pins = ['y_re','y_im','e_re','e_im'] if complex_data else ['y','e']
                expected = dict(zip(pins, traces))
                for suffix, rows in zip(['_re','_im'] if complex_data else [''], traces[len(pins):]):
                    for k in range(2):
                        expected[f'w{k}{suffix}_out'] = [row[k] for row in rows]
                index = -graph['dataLatency']
                for clock, fire in enumerate(enabled):
                    index += fire
                    if index >= 0:
                        for pin, samples in expected.items():
                            self.assertEqual(signals[pin][clock], samples[index], (variant, pin, clock))

    def test_updates_smaller_than_half_a_weight_step(self):
        from flow_compiler.lms_model import lms_model
        from random import Random
        rng = Random(5)
        inputs = {k: [rng.randrange(-32768, 32768) for _ in range(60)] for k in ('x', 'd')}
        # With few weight bits every update rounds to zero, or nearly so.
        for params in (dict(weightBits=4), dict(weightBits=5), dict(weightFraction=0)):
            graph, signals = self.run_graph('lms', params, dict(inputs, enable=[1]*60))
            weight_bits = params.get('weightBits', 16)
            y, e, weights = lms_model(inputs['x'], inputs['d'], taps=4, data_bits=16, weight_bits=weight_bits,
                                      weight_fraction=params.get('weightFraction'))
            latency = graph['dataLatency'] - 1  # Recordings are taken after each clock edge.
            with self.subTest(params=params):
                self.assertEqual(signals['e'][latency:], e[:60-latency])
                self.assertEqual(signals['w0_out'][latency:], [row[0] for row in weights][:60-latency])

    def test_scrambler_words_of_any_width(self):
        from random import Random
        rng = Random(9)
        for width in (1, 8, 16, 17, 31, 32):
            words = [rng.getrandbits(width) for _ in range(12)]
            last = [int(i % 5 == 4) for i in range(12)]
            _, signals = self.run_graph('lfsr_scrambler', dict(dataWidth=width),
                                        dict(data=words, valid=[1]*12, last=last))
            state, expected = 169, []
            for word, end in zip(words, last):
                keystream = 0
                for _ in range(width):
                    bit = (state >> 14 ^ state >> 13) & 1
                    state, keystream = (state << 1 | bit) & 0x7fff, keystream << 1 | bit
                expected.append(word ^ keystream)
                state = 169 if end else state
            with self.subTest(width=width):
                self.assertEqual(signals['y'], expected)

    def test_arithmetic_alignment(self):
        cases = [
            ('booth_multiplier', {}, ['multiplier','multiplicand'], ['product']),
            ('csd_multiplier', {'constant':-53}, ['x'], ['y']),
            ('carry_save_adder', {'operands':7}, ['a'+str(i) for i in range(7)], ['sum_word','carry_word','total']),
            ('ripple_carry_adder', {'width':13}, ['a','b','carry_in'], ['sum','carry_out']),
            ('number_code', {'mode':'binary_to_bcd'}, ['x'], ['y']),
            ('number_code', {'mode':'bcd_to_binary'}, ['x'], ['y']),
            ('reciprocal', {'iterations':2}, ['b'], ['y']),
        ]
        for name, params, inputs, outputs in cases:
            data = {pin:[((i+3)*(j+1)*19) % (2 if pin == 'carry_in' else 128) for i in range(32)]
                    for j,pin in enumerate(inputs)}
            if name == 'reciprocal':
                data['b'] = [2048 + 63*i for i in range(32)]
            original, plain = self.run_graph(name, params, data)
            graph, registered = self.run_graph(name, dict(params,pipelined=True), data)
            shift = graph['dataLatency'] - max(1, original['dataLatency'])
            self.assertGreater(shift, 0)
            for pin in outputs:
                self.assertEqual(registered[pin][shift:], plain[pin][:-shift], (name, pin))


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
        from flow_compiler.hdl_generator import generate_amaranth
        self.module["name"] = "Moving\nSum"
        window = next(n for n in self.module["graph"]["nodes"] if n["id"] == "window")
        window["data"]["name"] = "Sample\r\nWindow"
        source, *_ = generate_amaranth(self.module, simulation_mode=True)
        self.assertIn("# Module: Moving Sum", source)
        self.assertIn("# Sample Window", source)
        compile(source, "<generated>", "exec")

    def test_signal_identity(self):
        from flow_compiler.ir_schema import normalize_and_validate_ir, IRValidationError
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
        from flow_compiler.simulation import _cached_model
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
