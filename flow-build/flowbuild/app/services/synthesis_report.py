"""Machine-readable FPGA resource counts, separate from timing/device capacity."""
from collections import Counter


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
