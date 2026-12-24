"""Resource use of Artix-7 and Kintex-7 parts, mapped by Yosys. Capacities are from AMD DS180."""
from collections import Counter, defaultdict, deque

from app.services.synthesis.adapter import TOP, Adapter


class Xc7(Adapter):
    id = 'xc7'
    tools = ('yosys',)

    def run(self, job):
        script = f'synth_xilinx -family xc7 -top {TOP} -noiopad -noclkbuf'
        flat = job.map(script + ' -flatten')
        report = xc7_resources(flat, TOP)
        report.update(capacity=self.parts[job.part], paths=structural(flat, job.origins), toolVersion=job.yosys_version())
        del flat
        if job.origins.instances:
            try:
                report['hierarchy'] = hierarchy(job.map(script), job.origins)
            except ValueError as error:
                job.warnings.append('Separate hierarchy estimate unavailable: ' + str(error))
        return report


def xc7_resources(netlist, top):
    """Require flattened mapped output; never mistake library definitions for usage."""
    modules = netlist['modules']
    cells = modules[top].get('cells', {})
    for cell in cells.values():
        definition = modules.get(cell['type'])
        attributes = definition.get('attributes', {}) if definition else {}
        # Yosys library blackboxes can retain timing/specify cells. They are
        # primitive definitions, not unflattened user hierarchy to recurse into.
        blackbox = attributes.get('blackbox', 0)
        is_blackbox = int(blackbox, 2) != 0 if isinstance(blackbox, str) else bool(blackbox)
        if definition and definition.get('cells') and not is_blackbox:
            raise ValueError('Resource reporting requires a flattened top module')
    counts = Counter(cell['type'] for cell in cells.values())
    bram18, bram36 = counts['RAMB18E1'], counts['RAMB36E1']
    return {
        'targetFamily':'xc7',
        'cells':dict(sorted(counts.items())),
        'resources':{
            'logicLUTs':sum(counts[f'LUT{i}'] for i in range(1,7)),
            'flipFlops':sum(value for key,value in counts.items() if key.startswith('FD')),
            'blockRAM18':bram18, 'blockRAM36':bram36,
            'blockRAM18Equivalents':bram18 + 2*bram36,
            'DSP48':counts['DSP48E1'],
        },
        'blockRamCells':bram18+bram36,
        'unmappedMemoryCells':sum(value for key,value in counts.items() if key.startswith('$mem')),
        # A family is not a part; no honest utilization percentage or Fmax yet.
        'device':None, 'capacity':None, 'timingVerified':False,
    }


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
