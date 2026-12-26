"""Regression checks for the compiler boundary, recordings and exported artifacts."""
from pathlib import Path
from io import BytesIO
import json
import sys
import unittest
from unittest.mock import patch
from copy import deepcopy

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'flow-build/flowbuild'))
from app import create_app, internal_client
from flow_client import Client
from flow_compiler.dsp_graphs import GraphBuilder
from flow_runtime.cosim import replay_capture
from flow_compiler.ir_schema import normalize_and_validate_ir
from flow_compiler.design_identity import design_revision, revision_with_layout
from flow_compiler.design_file import parse_design
from flow_compiler.signals import fmt


class Identity(unittest.TestCase):
    captures = json.loads((ROOT / 'scripts/captures_0_4.json').read_text())

    def setUp(self):
        graph = GraphBuilder('pass_through', 'Identity test', 'x')
        graph.output(graph.node('x','inPort',[],fmt(8)), 'y')
        self.module, _ = normalize_and_validate_ir(graph.module())
        self.client = internal_client()

    def test_layout_does_not_change_hardware(self):
        other = deepcopy(self.module)
        other['graph']['nodes'][0]['position']['x'] += 10
        other['graph']['edges'][0]['data'] = {'wireHint': 'test', 'centerX': 2}
        self.assertEqual(design_revision(self.module), design_revision(other))
        other['graph']['edges'][0]['data']['wireName'] = 'new_net'
        self.assertNotEqual(design_revision(self.module), design_revision(other))

    def test_results_from_earlier_versions_still_match(self):
        saved = parse_design((ROOT / 'site/media/frequency_translator.flow').read_text())
        self.assertEqual(design_revision(normalize_and_validate_ir(saved)[0]),
                         'sha256:41ec9f7680ab2e28337a82f768f18102eeb58a1c5742769f6be23275844c5977')  # From 0.7.3
        for capture in self.captures:
            module, _ = normalize_and_validate_ir(capture['module'])
            self.assertEqual(capture['designRevision'], revision_with_layout(module))

    def test_authenticated_client(self):
        backend = create_app('test-session').test_client()
        self.assertEqual(backend.post('/api/simulate/experiment').status_code, 401)

        def dispatch(request, timeout):
            self.assertNotIn('Authorization', request.headers)
            response = backend.post(request.selector, headers=dict(request.header_items()), data=request.data)
            self.assertEqual(response.status_code, 200, response.json)
            return BytesIO(response.data)

        with patch('flow_client.build_opener') as opener:
            opener.return_value.open.side_effect = dispatch
            run = Client(token='test-session').design(self.module).simulate({'x': [2, 4]}, vcd=False)
            self.assertEqual(run['y'].raw_real, (2, 4))
            with self.assertRaisesRegex(ValueError, 'local Flow'):
                Client('http://example.invalid', token='test-session').design(self.module).simulate()
            opener.return_value.open.assert_called_once()

    def test_build(self):
        info = self.client.get('/health/?tools=1').json['rtl']
        self.assertRegex(info['compiler'], '^[a-f0-9]{64}$')
        self.assertEqual(info['compiler'], self.client.get('/health/?tools=1').json['rtl']['compiler'])

    @unittest.skipUnless('--rtl' in sys.argv, 'requires Icarus')
    def test_actual_replay(self):
        capture = dict(module=self.module, designRevision=design_revision(self.module),
                       clocks=2, reset=[], signals={'x':['1','2'],'y':['1','2']}, simulator='icarus')
        report = replay_capture(capture)
        self.assertTrue(report['rtlMatches'])
        self.assertEqual(report['build']['compiler'], self.client.get('/health/?tools=1').json['rtl']['compiler'])
        self.assertRegex(report['build']['files']['pass_through.v'], '^[a-f0-9]{64}$')
        capture['module']['graph']['nodes'][0]['data']['name'] = 'different'
        with self.assertRaisesRegex(ValueError, 'recorded design'):
            replay_capture(capture)

if __name__ == '__main__':
    unittest.main(argv=[sys.argv[0]])
