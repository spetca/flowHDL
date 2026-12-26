"""Any part that an installed Vivado knows, routed out of context."""
import math
from pathlib import Path
import re

from flow_runtime.synthesis.adapter import Adapter


class Vivado(Adapter):
    id = 'vivado'
    tools = ('vivado',)
    timeout = 1800

    def check_part(self, part):
        # Part names are interpolated into Tcl and used for the ZIP download name.
        if (not isinstance(part, str) or not re.fullmatch(r'[a-zA-Z][a-zA-Z0-9_.-]{1,126}', part)
                or not re.search('[0-9]', part)):
            raise ValueError('Enter a full Vivado FPGA part number including the speed grade')

    def run(self, job):
        Path('run.tcl').write_text(self.kit(job.part, job.mhz), encoding='utf-8')
        job.invoke('vivado', '-mode', 'batch', '-source', 'run.tcl', '-nojournal', '-nolog')
        report = vivado_result(1000/job.mhz, job.origins, job.part, self.parts)
        with Path('synthesis.log').open(errors='replace') as log:
            report['toolVersion'] = next((line.strip() for line in log if 'Vivado v' in line), 'Vivado')
        return report

    def kit(self, part, mhz):
        self.check_part(part)
        return vivado_script(part, mhz)


def vivado_script(part, mhz):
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


def vivado_result(period, origins, part, capacities):
    rows = []
    for line in Path('paths.tsv').read_text().splitlines():
        start,end,slack,delay,levels = line.split('\t')
        rows.append(dict(start=start,end=end,slackNs=float(slack),delayNs=float(delay),
                         levels=int(levels),trace=origins.trace([start.rsplit('/',1)[0],end.rsplit('/',1)[0]])))
    if not rows:
        raise ValueError('Vivado reported no constrained register paths')
    worst = min(p['slackNs'] for p in rows)
    if not math.isfinite(worst) or worst>=period:
        raise ValueError('Invalid Vivado slack')
    text = Path('utilization.rpt').read_text()
    counts, capacity = vivado_resources(text)
    return dict(targetFamily='xc7' if part in capacities else 'vivado', resources=counts,
                capacity=capacity or capacities.get(part), utilizationText=text[:60000], cells={},unmappedMemoryCells=0,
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
