"""Exercise report boundaries without requiring proprietary tool installations."""
import io
import json
import sys
import tempfile
import unittest
from unittest.mock import Mock, patch
from contextlib import chdir
from pathlib import Path
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'flow-build/flowbuild'))
from app import internal_client
from flow_runtime.synthesis import ADAPTERS
from flow_runtime.synthesis.adapter import CATALOG, TOP, Origins
from flow_runtime.synthesis.ecp5 import nextpnr_result
from flow_runtime.synthesis.vivado import vivado_result
from flow_runtime.synthesis.xc7 import structural

PARTS = CATALOG['xc7']['parts']
PART = next(iter(PARTS))


class ReportTests(unittest.TestCase):
    def setUp(self):
        self.client = internal_client()
        self.origins = Origins({'graph':{'nodes':[], 'edges':[]}})

    def test_router_beside_configured_yosys(self):
        from flow_runtime.synthesis.tools import find
        with tempfile.TemporaryDirectory() as tmp:
            yosys, router = [Path(tmp).resolve()/name for name in ('yowasp-yosys','yowasp-nextpnr-ecp5')]
            for tool in (yosys, router):
                tool.touch(mode=0o700)
            with patch.dict('os.environ', {'PATH':'', 'FLOW_SYNTH_YOSYS':str(yosys)},clear=True):
                self.assertEqual(find('nextpnr-ecp5'), str(router))
                with patch.dict('os.environ', {'FLOW_NEXTPNR_ECP5':str(router)+'-missing'}):
                    self.assertIsNone(find('nextpnr-ecp5'))

    def test_tool_order(self):
        from flow_runtime.synthesis.tools import find
        with tempfile.TemporaryDirectory() as tmp:
            for name in ('yosys','yowasp-yosys'):
                (Path(tmp)/name).touch(mode=0o700)
                with patch.dict('os.environ',{'PATH':tmp},clear=True):
                    self.assertEqual(Path(find('yosys')).name,name)

    def test_ecp5_routes_the_requested_part(self):
        calls=[]
        job=Mock(part='LFE5U-25F-7CABGA256',mhz=100,tools={'nextpnr-ecp5':'nextpnr'},origins=self.origins)
        job.invoke.side_effect=lambda *arguments:calls.append(arguments)
        job.read_json.return_value={'utilization':{key:dict(used=0,available=1) for key in CATALOG['ecp5']['resources']}}
        job.yosys_version.return_value='yosys'
        ADAPTERS['ecp5'].run(job)
        for option in ('--25k','CABGA256','7'):
            self.assertIn(option,calls[0])

    def test_kits(self):
        for target in ('xc7','ecp5'):
            response=self.client.post('/api/synthesis/run',json=dict(target=target,module={},kit=True))
            self.assertEqual(response.status_code,400)
            self.assertIn('another machine',response.json['error'])

    def test_vivado_without_paths(self):
        with tempfile.TemporaryDirectory() as tmp, chdir(tmp):
            Path('paths.tsv').write_text('')
            with self.assertRaisesRegex(ValueError,'no constrained'):
                vivado_result(8,self.origins,PART,PARTS)

    def test_request_is_bounded(self):
        for extra in [dict(part='unknown'), dict(part='xc7;exit'), dict(part='xc7[exit]'),
                      dict(part='../xc7'), dict(part='xc7\n'), dict(part=['xc7']), dict(clockMHz=False), dict(clockMHz=0),
                      dict(clockMHz=1001), dict(clockMHz='125'), dict(command='route')]:
            response = self.client.post('/api/synthesis/run',json=dict(target='vivado',module={},**extra))
            self.assertEqual(response.status_code,400)

    def test_depth_stops_at_register(self):
        ff=lambda d,q:dict(type='FDRE',connections={'D':[d],'Q':[q]})
        lut=lambda i,o:dict(type='LUT1',connections={'I0':[i],'O':[o]},
                            port_directions={'I0':'input','O':'output'})
        cells={'a':ff(7,1),'b':lut(1,2),'c':lut(2,3),'d':ff(3,4),'e':lut(4,7)}
        paths=structural({'modules':{TOP:dict(cells=cells,netnames={})}},self.origins)
        self.assertEqual([p['levels'] for p in paths],[2,1])

    def test_nextpnr_missing_and_failing(self):
        usage={key:dict(used=1,available=100) for key in ['TRELLIS_COMB','TRELLIS_FF','DP16KD','MULT18X18D']}
        data={'utilization':usage,'fmax':{}}
        self.assertNotIn('timing',nextpnr_result(data,125,self.origins))
        data['fmax']['clk']={'achieved':100}
        self.assertEqual(nextpnr_result(data,125,self.origins)['timing']['slackNs'],-2)

    def test_vivado_parser_fixture(self):
        with tempfile.TemporaryDirectory() as tmp, chdir(tmp):
            Path('paths.tsv').write_text('reg_a/Q\treg_b/D\t-2.000\t9.8\t10\n')
            Path('utilization.rpt').write_text('| Slice LUTs* | 100 |\n| Slice Registers | 5 |\n'
                                               '| Block RAM Tile | 1.5 |\n| DSPs | 2 |\n')
            for name in ['timing.rpt','hierarchy.rpt']:
                Path(name).write_text('fixture')
            result=vivado_result(8,self.origins,PART,PARTS)
            self.assertEqual(result['resources']['blockRAM18Equivalents'],3)
            self.assertEqual(result['timing']['fmaxMHz'],100)
            self.assertEqual(result['capacity'],PARTS[PART])
            artix=vivado_result(8,self.origins,'xc7a200tfbg484-2',PARTS)
            self.assertEqual(artix['capacity']['logicLUTs'],134600)
            self.assertEqual(artix['capacity']['blockRAM18Equivalents'],730)

    def test_custom_vivado_part(self):
        part = 'xczu7ev-ffvc1156-2-e'
        module = json.loads((ROOT/'flow-hdl/public/ip/difi_core.json').read_text(encoding='utf8'))
        response = self.client.post('/api/synthesis/run', json=dict(module=module,kit=True,target='vivado',part=part))
        self.assertEqual(response.status_code,200)
        with ZipFile(io.BytesIO(response.data)) as kit:
            script = kit.read('run.tcl').decode()
            self.assertIn('set part '+part,script)
            self.assertIn('get_parts -quiet $part',script)
        self.assertEqual(self.client.post('/api/synthesis/run',json=dict(module={},target='xc7',part=part)).status_code,400)
        with tempfile.TemporaryDirectory() as tmp, chdir(tmp):
            Path('paths.tsv').write_text('a/Q\tb/D\t1.0\t7.0\t3\n')
            Path('utilization.rpt').write_text(
                '| Site Type | Used | Fixed | Prohibited | Available | Util% |\n'
                '| CLB LUTs* | 97 | 0 | 0 | 230,400 | 0.04 |\n'
                '| CLB Registers | 45 | 0 | 0 | 460800 | 0.01 |\n'
                '| Block RAM Tile | 2.5 | 0 | 0 | 312 | 0.8 |\n'
                '| URAM | 0 | 0 | 0 | 96 | 0 |\n')
            for name in ['timing.rpt','hierarchy.rpt']:
                Path(name).write_text('fixture')
            report = vivado_result(8,self.origins,part,PARTS)
            self.assertEqual(report['resources'],dict(logicLUTs=97,flipFlops=45,blockRAM18Equivalents=5,URAM=0))
            self.assertEqual(report['capacity'],dict(logicLUTs=230400,flipFlops=460800,blockRAM18Equivalents=624,URAM=96))

    def test_artix_kit(self):
        part='xc7a200tfbg484-2'
        self.assertIn(part,ADAPTERS['vivado'].parts)
        module=json.loads((ROOT/'flow-hdl/public/ip/difi_core.json').read_text(encoding='utf8'))
        response=self.client.post('/api/synthesis/run',json=dict(module=module,kit=True,target='vivado',part=part,clockMHz=240))
        self.assertEqual(response.status_code,200,response.status)
        self.assertIn(part,response.headers['Content-Disposition'])
        with ZipFile(io.BytesIO(response.data)) as kit:
            script=kit.read('run.tcl').decode()
            self.assertIn('set part '+part,script)
            self.assertIn('set period 4.166667',script)

    def test_vivado_kit(self):
        module=json.loads((ROOT/'flow-hdl/public/ip/difi_core.json').read_text(encoding='utf8'))
        response=self.client.post('/api/synthesis/run',json=dict(module=module,kit=True,target='vivado',clockMHz=200))
        self.assertEqual(response.status_code,200,response.status)
        with ZipFile(io.BytesIO(response.data)) as kit:
            script=kit.read('run.tcl').decode()
            for command in ['set period 5.000000',PART,'-mode out_of_context','route_design','get_timing_paths']:
                self.assertIn(command,script)
            self.assertTrue(any(name.endswith('.v') for name in kit.namelist()))


if __name__=='__main__':
    unittest.main()
