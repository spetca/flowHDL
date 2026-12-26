"""ECP5 parts, mapped by Yosys and routed by nextpnr."""
import math
from pathlib import Path
import re

from flow_runtime.synthesis.adapter import TOP, Adapter


class Ecp5(Adapter):
    id = 'ecp5'
    tools = ('yosys', 'nextpnr-ecp5')

    def run(self, job):
        size, speed, package = re.fullmatch(r'LFE5U-(\d+)F-(\d)(\w+)', job.part).groups()
        job.map(f'synth_ecp5 -top {TOP} -noiopad')
        job.invoke('nextpnr-ecp5', f'--{size}k', '--package', package, '--speed', speed, '--out-of-context',
                   '--json', 'mapped.json', '--freq', str(job.mhz), '--report', 'route.json', '--timing-allow-fail')
        report = nextpnr_result(job.read_json('route.json'), job.mhz, job.origins)
        return {**report, 'toolVersion': job.yosys_version() + ' / ' + Path(job.tools['nextpnr-ecp5']).name}


def nextpnr_result(data, mhz, origins):
    usage = data['utilization']
    keys = ('TRELLIS_COMB','TRELLIS_FF','DP16KD','MULT18X18D')
    report = dict(resources={k:usage[k]['used'] for k in keys},
                  capacity={k:usage[k]['available'] for k in keys},
                  cells={k:v['used'] for k,v in usage.items() if v['used']},
                  targetFamily='ecp5', unmappedMemoryCells=0)
    clock = data.get('fmax',{}).get('clk',{})
    fmax = clock.get('achieved',0)
    if fmax>0 and math.isfinite(fmax):
        report['timing'] = dict(fmaxMHz=fmax, slackNs=1000/mhz-1000/fmax)
    paths = []
    for entry in data.get('critical_paths',[]):
        path = entry['path']
        if not path or entry['from']!='posedge clk' or entry['to']!='posedge clk':
            continue
        nets = [name for p in path for name in (p['from']['cell'],p.get('net','')) if name]
        paths.append(dict(start=path[0]['from']['cell'],end=path[-1]['to']['cell'],
                          delayNs=sum(p['delay'] for p in path), trace=origins.trace(nets)))
    return dict(report,paths=paths[:5])
