"""One isolated, allowlisted local synthesis; invoked only by the backend."""
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
from zipfile import ZIP_DEFLATED, ZipFile

from flow_runtime.synthesis import options
from flow_runtime.synthesis.adapter import TOP, Job, Origins
from flow_compiler.hdl_generator import generate_validated_amaranth
from flow_compiler.ir_schema import normalize_and_validate_ir
from flow_compiler.verilog import verilog_files

LOG = Path('synthesis.log')


def _refuse_external_hdl(graph):
    for node in graph.get('nodes', []):
        if node['data'].get('id') == 'blackbox' and 'graph' not in node['data']:
            raise ValueError('External HDL black boxes are not supported by local synthesis yet')
        if 'graph' in node['data']:
            _refuse_external_hdl(node['data']['graph'])


def _write_kit(adapter, part, mhz, inputs, fingerprint):
    Path('run.tcl').write_text(adapter.kit(part, mhz), encoding='utf-8')
    with ZipFile('kit.zip', 'w', ZIP_DEFLATED) as kit:
        for name in [*inputs, 'run.tcl']:
            kit.write(name)
        kit.writestr('README.txt', f"{adapter.facts['kit']['help'].replace('`', '')}\n{part}, {mhz} MHz, single-clock OOC. "
                     f"See timing.rpt, hierarchy.rpt and utilization.rpt.\nSource SHA256 {fingerprint}\n")


def run(request, tools):
    module, diagnostics = normalize_and_validate_ir(request['module'])
    _refuse_external_hdl(module['graph'])
    design_name = module.get('name', 'flow_module')
    fingerprint = hashlib.sha256(json.dumps(module, sort_keys=True, separators=(',', ':')).encode()).hexdigest()
    module['name'] = TOP
    source, extras, _, _ = generate_validated_amaranth(module)
    if extras:
        raise ValueError('Extra HDL files are not supported by local synthesis yet')
    inputs = []
    for index, file in enumerate(verilog_files(source, module)):
        inputs.append(f'input_{index}.v')
        Path(inputs[-1]).write_text(file['content'], encoding='utf-8')
    adapter, part, mhz = options(request)
    if request.get('kit'):
        _write_kit(adapter, part, mhz, inputs, fingerprint)
        return {'success': True}
    job = Job(tools, inputs, Origins(module), part, mhz)
    try:
        report = adapter.run(job)
        report.update(device=part, clockMHz=mhz, format='flow-utilization', formatVersion=1,
                      sourceFingerprint='sha256:' + fingerprint, designName=design_name, warnings=job.warnings,
                      timingVerified=False, diagnostics=diagnostics, target=adapter.id)
        result = {'success': True, 'report': report}
    except (ValueError, OSError, subprocess.SubprocessError) as error:
        result = report = {'success': False, 'error': str(error)}
    if LOG.exists():
        with LOG.open(errors='replace') as log:
            for line in log:
                if 'warning:' in line.lower() and len(job.warnings) < 50:
                    job.warnings.append(line.strip()[:500])
        with LOG.open('rb') as log:
            log.seek(max(0, LOG.stat().st_size - 65536))
            report['log'] = log.read(65536).decode('utf-8', errors='replace')
    return result


if __name__ == '__main__':
    destination = Path(sys.argv[1])
    try:
        if os.name == 'posix':
            import resource
            # YoWASP's first-run compiled module cache is ~168 MiB. The old
            # 128 MiB limit broke cold starts even for the version command.
            resource.setrlimit(resource.RLIMIT_FSIZE, (512*1024*1024, 512*1024*1024))
        result = run(**json.load(sys.stdin))
    except Exception as error:
        result = {'success': False, 'error': str(error)}
    destination.write_text(json.dumps(result))
