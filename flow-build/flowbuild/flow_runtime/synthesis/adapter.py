"""What every synthesis target shares: the facts in the catalog, a working folder, and names from the graph."""
import json
import os
from pathlib import Path
import re
import subprocess

from flow_compiler.block_contracts import schema_path
from flow_compiler.hdl_generator.rtl_trace import instance_paths

TOP = 'flow_synthesis_top'  # A fixed name keeps user strings out of tool command syntax.
CATALOG = json.loads(schema_path('synthesis-targets.v1.json').read_text(encoding='utf-8'))['targets']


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


class Job:
    """One synthesis run in the current folder, with the Verilog already written there."""
    def __init__(self, tools, inputs, origins, part, mhz):
        self.tools, self.inputs, self.origins, self.part, self.mhz = tools, inputs, origins, part, mhz
        self.warnings = []

    def invoke(self, tool, *arguments):
        with Path('synthesis.log').open('ab') as log:
            process = subprocess.run([self.tools[tool], *arguments], stdout=log, stderr=subprocess.STDOUT)
        if process.returncode:
            raise ValueError(Path(self.tools[tool]).name + ' failed. See synthesis log.')

    def read_json(self, name):
        if Path(name).stat().st_size > 256*1024*1024:
            raise ValueError('Mapped netlist exceeds 256 MiB')
        return json.loads(Path(name).read_text(encoding='utf-8'))

    def map(self, command):
        """Map the design with Yosys and return its netlist."""
        Path('run.ys').write_text('read_verilog ' + ' '.join(self.inputs) + '\n' + command +
                                  '\ncheck -assert\nwrite_json mapped.json\n')
        self.invoke('yosys', '-T', '-s', 'run.ys')
        return self.read_json('mapped.json')

    def yosys_version(self):
        return subprocess.check_output([self.tools['yosys'], '-V'], text=True, timeout=30).strip()


class Adapter:
    """Runs one entry of the target catalog. A new target needs an entry there and a subclass here."""
    id: str
    tools: tuple[str, ...]  # Names in tools.py. All of them are needed.
    timeout = 600

    def __init__(self):
        self.facts = CATALOG[self.id]

    @property
    def parts(self):
        return self.facts['parts'] or CATALOG[self.facts['partsOf']]['parts']

    def check_part(self, part):
        if part not in self.parts:
            raise ValueError('Unsupported FPGA part')

    def run(self, job):
        """Return the report, with `toolVersion`, or raise ValueError."""
        raise NotImplementedError

    def kit(self, part, mhz):
        """The script that repeats the run on another machine, if the catalog entry offers a kit."""
        raise ValueError(f"{self.facts['label']} cannot be prepared for another machine")
