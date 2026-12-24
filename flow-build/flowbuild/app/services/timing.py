"""Single-clock, out-of-context synthesis. No board pin or external IO assumptions."""
from collections import Counter, defaultdict, deque
import math
from pathlib import Path
import re
import subprocess

from flow_compiler.hdl_generator.rtl_trace import instance_paths
from app.services.synthesis_report import xc7_resources

TOP = 'flow_synthesis_top'
# AMD DS180, Artix-7 and Kintex-7 FPGA feature summary. Each slice has four LUTs and eight FFs.
KIN = {'logicLUTs': 298600, 'flipFlops': 597200, 'DSP48': 1920, 'blockRAM18Equivalents': 1910}
ARTIX = {'logicLUTs': 134600, 'flipFlops': 269200, 'DSP48': 740, 'blockRAM18Equivalents': 730}
CAPACITIES = {
    'xc7k480tffg1156-2': KIN,
    'xc7k480tffg1156-1': KIN,
    'xc7a200tfbg484-2': ARTIX,
    'xc7a200tfbg484-1': ARTIX,
}
PARTS = tuple(CAPACITIES)
ECP = 'LFE5U-85F-6CABGA381'


def validate_vivado_part(part):
    # Part names are interpolated into Tcl and used for the ZIP download name.
    if (not isinstance(part, str) or not re.fullmatch(r'[a-zA-Z][a-zA-Z0-9_.-]{1,126}', part)
            or not re.search('[0-9]', part)):
        raise ValueError('Enter a full Vivado FPGA part number including the speed grade')


def options(payload):
    target = payload.get('target')
    if target not in ('xc7', 'vivado', 'ecp5'):
        raise ValueError('Unsupported synthesis target')
    part = payload.get('part', ECP if target == 'ecp5' else PARTS[0])
    if target == 'vivado':
        validate_vivado_part(part)
    elif part not in ((ECP,) if target == 'ecp5' else PARTS):
        raise ValueError('Unsupported FPGA part')
    mhz = payload.get('clockMHz', 125)
    if type(mhz) not in (int, float) or not 1 <= mhz <= 1000:
        raise ValueError('Choose a clock from 1 to 1000 MHz')
    return target, part, mhz


class Origins:
    """Only highlight nets matching a declared graph alias or enclosing instance."""
    def __init__(self, module):
        self.instances, self.scopes = instance_paths(module)
        self.names = {}
        def visit(graph, prefix):
            for node in graph['nodes']:
                path = prefix + (node['id'],)
                self.names[path] = node['data'].get('name') or node['id']
                if node['data'].get('graph'):
                    visit(node['data']['graph'], path)
        visit(module['graph'], ())

    def label(self, path):
        return ' / '.join(self.names[path[:i+1]] for i in range(len(path)))

    def resolve(self, name):
        clean = re.sub(r'\[\d+\]$', '', name.replace('/', '.'))
        scope, _, net = clean.rpartition('.')
        aliases = self.scopes.get(scope, {})
        for candidate in (net, re.split(r'_(?:TRELLIS_FF|LUT[1-6]|PFUMX|CCU2C|reg)_?', net)[0]):
            if candidate in aliases:
                return aliases[candidate][0]
        return self.instances.get(scope, ())

    def trace(self, names):
        paths = dict.fromkeys(self.resolve(n) for n in names)
        return [dict(ids=list(p), label=self.label(p)) for p in paths if p][:128]


def structural(netlist, origins):
    """Longest mapped combinational chain between FFs. Count cells, never infer ns."""
    module = netlist['modules'][TOP]
    names = defaultdict(list)
    for name, net in module['netnames'].items():
        if not name.startswith('$'):
            for bit in net['bits']:
                names[bit].append(name)
    # Exclude hard macros. CARRY4 is counted as one cell, with conservative arcs.
    edges, incoming, depth, prev = defaultdict(list), Counter(), {}, {}
    ends = []
    for cell in module['cells'].values():
        kind, ports = cell['type'], cell['connections']
        if kind.startswith('FD'):
            q = ports['Q'][0]
            depth[q] = 0
            ends.extend((pin, b, q) for pin, bits in ports.items() if pin not in ('C','Q') for b in bits)
        elif kind.startswith(('LUT','MUXF','INV','CARRY4')):
            inputs = {b for k,bits in ports.items() if cell['port_directions'][k]=='input'
                      for b in bits if isinstance(b,int)}
            for k,bits in ports.items():
                if cell['port_directions'][k]!='output':
                    continue
                for b in bits:
                    incoming[b] = len(inputs)
                    for src in inputs:
                        edges[src].append((b,kind))
    todo = deque(n for n in edges if not incoming[n])
    while todo:
        src = todo.popleft()
        for b,kind in edges[src]:
            if src in depth and depth[src]+1 > depth.get(b,-1):
                depth[b],prev[b] = depth[src]+1,(src,kind)
            incoming[b] -= 1
            if not incoming[b]:
                todo.append(b)
    def alias(b):
        return max(names[b], key=lambda n:len(origins.resolve(n)), default=f'bit {b}')
    paths, seen = [], set()
    for pin,b,q in sorted(ends,key=lambda e:-depth.get(e[1],-1)):
        if not depth.get(b) or len(paths)>=5:
            break
        chain, cells = [b], []
        while b in prev:
            b,kind = prev[b]
            chain.append(b)
            cells.append(kind)
        start, end = alias(b), alias(q)
        if (start,end,pin) in seen:
            continue
        seen.add((start,end,pin))
        trace = origins.trace([alias(x) for x in reversed(chain)]+[end])
        # A named net near the middle is a review point, not permission to retime.
        middle = None
        for i in sorted(range(1,len(chain)-1),key=lambda i:abs(i-len(chain)/2)):
            source = alias(chain[i])
            scope,_,signal = source.rpartition('.')
            entry = origins.scopes.get(scope,{}).get(signal)
            if entry and entry[2] not in ('delay','inPort','outPort','constant'):
                middle = origins.label(entry[0])
                break
        paths.append(dict(start=start,end=end+'/'+pin,levels=len(cells),
                          cells=dict(Counter(cells)),trace=trace,reviewPoint=middle))
    return paths


def hierarchy(netlist, origins):
    rows = []
    def visit(name, prefix):
        mod = netlist['modules'][name]
        leaves = {}
        for instance,cell in mod['cells'].items():
            scope = prefix+instance
            if scope in origins.instances and cell['type'] in netlist['modules']:
                visit(cell['type'],scope+'.')
            else:
                leaves[instance] = cell
        counts = xc7_resources({'modules':{TOP:{'cells':leaves}}},TOP)['resources']
        path = origins.instances.get(prefix.rstrip('.'),())
        rows.append(dict(label=origins.label(path) or 'Top level', ids=list(path), resources=counts))
    visit(TOP,'')
    return sorted(rows,key=lambda r:-r['resources']['logicLUTs'])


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


def vivado_script(part, mhz):
    validate_vivado_part(part)
    return f"""set part {part}
set period {1000/mhz:.6f}
""" + r"""
if {[llength [get_parts -quiet $part]] != 1} {error "Part $part is unavailable in this Vivado installation"}
read_verilog [glob input_*.v]
set constraints [open flow_clock.xdc w]
puts $constraints [format {create_clock -name flow_clk -period %s [get_ports clk]} $period]
close $constraints
read_xdc -mode out_of_context flow_clock.xdc
synth_design -top flow_synthesis_top -part $part -mode out_of_context
if {[llength [get_ports -quiet clk]] != 1} {error "Timing requires a registered design with clk"}
if {[llength [get_clocks -quiet flow_clk]] != 1} {error "Missing clock constraint"}
opt_design
place_design
route_design
report_route_status -file route.rpt
report_utilization -file utilization.rpt
report_utilization -hierarchical -file hierarchy.rpt
report_timing_summary -report_unconstrained -file timing.rpt
set paths [get_timing_paths -setup -from [get_clocks flow_clk] -to [get_clocks flow_clk] -max_paths 5]
if {![llength $paths]} {error "No constrained register paths"}
set fd [open paths.tsv w]
foreach p $paths {
    set row {}
    foreach prop {STARTPOINT_PIN ENDPOINT_PIN SLACK DATAPATH_DELAY LOGIC_LEVELS} {
        lappend row [get_property $prop $p]
    }
    puts $fd [join $row "\t"]
}
close $fd
"""


def vivado_result(period, origins, part=PARTS[0]):
    rows = []
    for line in Path('paths.tsv').read_text().splitlines():
        start,end,slack,delay,levels = line.split('\t')
        rows.append(dict(start=start,end=end,slackNs=float(slack),delayNs=float(delay),
                         levels=int(levels),trace=origins.trace([start.rsplit('/',1)[0],end.rsplit('/',1)[0]])))
    worst = min(p['slackNs'] for p in rows)
    if not math.isfinite(worst) or worst>=period:
        raise ValueError('Invalid Vivado slack')
    text = Path('utilization.rpt').read_text()
    counts, capacity = vivado_resources(text)
    return dict(targetFamily='xc7' if part in CAPACITIES else 'vivado', resources=counts,
                capacity=capacity or CAPACITIES.get(part), utilizationText=text[:60000], cells={},unmappedMemoryCells=0,
                timing=dict(slackNs=worst,fmaxMHz=1000/(period-worst)),paths=rows,
                hierarchyText=Path('hierarchy.rpt').read_text()[:60000],
                timingText=Path('timing.rpt').read_text()[:60000])


def vivado_resources(text):
    # Read column names because different device families include different columns.
    keys = {'Slice LUTs':'logicLUTs', 'CLB LUTs':'logicLUTs',
            'Slice Registers':'flipFlops', 'CLB Registers':'flipFlops',
            'DSPs':'DSP48', 'Block RAM Tile':'blockRAM18Equivalents', 'URAM':'URAM'}
    used, capacity = {}, {}
    columns = {}
    for line in text.splitlines():
        if not line.strip().startswith('|'):
            continue
        fields = [s.strip().rstrip('*').strip() for s in line.strip().strip('|').split('|')]
        if 'Used' in fields:
            columns = {name:i for i,name in enumerate(fields)}
            continue
        key = keys.get(fields[0])
        if not key or key in used:
            continue
        for dest, index in ((used, columns.get('Used', 1)), (capacity, columns.get('Available'))):
            if index is None or index >= len(fields):
                continue
            value = fields[index].replace(',', '')
            if re.fullmatch(r'[0-9]+(?:[.][0-9]+)?', value):
                count = float(value) * (2 if key == 'blockRAM18Equivalents' else 1)
                if count.is_integer():
                    dest[key] = int(count)
    return used, capacity
