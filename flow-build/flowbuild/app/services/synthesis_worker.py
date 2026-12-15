"""One isolated, allowlisted local synthesis; invoked only by the backend."""
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys

from app.services.ir_schema import normalize_and_validate_ir
from app.services.hdl_generator import generate_amaranth
from app.services.hdl_generator.graph_utils import to_class_name
from app.services.synthesis_report import xc7_resources


def run(payload, tool):
    # No external HDL/includes or user commands in this first synthesis surface.
    def check(graph):
        for node in graph.get('nodes', []):
            if node['data'].get('id') == 'blackbox':
                raise ValueError('External HDL black boxes are not supported by local synthesis yet')
            if 'graph' in node['data']: check(node['data']['graph'])
    check(payload['module']['graph'])
    module, diagnostics = normalize_and_validate_ir(payload['module'])
    design_name=module.get('name','flow_module')
    fingerprint = hashlib.sha256(json.dumps(module,sort_keys=True,separators=(',',':')).encode()).hexdigest()
    # Fixed internal top keeps user strings out of tool command syntax.
    module['name'] = 'flow_synthesis_top'
    source, extras, registry, instances = generate_amaranth(module)
    if extras: raise ValueError('Extra HDL files are not supported by local synthesis yet')
    from app.routes.generate_hdl import _verilog_files
    files = _verilog_files(source,to_class_name(module['name']),registry,module['name'],instances,module)
    if not files: raise ValueError('Verilog conversion produced no design')
    for index, file in enumerate(files):
        Path(f'input_{index}.v').write_text(file['content'])
    commands = 'read_verilog ' + ' '.join(f'input_{i}.v' for i in range(len(files))) + '\n'
    commands += 'synth_xilinx -family xc7 -top flow_synthesis_top -flatten -noiopad -noclkbuf\ncheck -assert\nwrite_json mapped.json\n'
    Path('run.ys').write_text(commands)
    version_process = subprocess.run([tool,'-V'],capture_output=True,text=True,timeout=60)
    if version_process.returncode:
        return {'success':False,'error':'Synthesis tool could not start. See the tool log.',
            'log':(version_process.stdout + version_process.stderr)[-65536:]}
    version = version_process.stdout.strip()
    with Path('synthesis.log').open('w') as log:
        process = subprocess.run([tool,'-T','-s','run.ys'],stdout=log,stderr=subprocess.STDOUT,timeout=100)
    with Path('synthesis.log').open('rb') as log:
        log.seek(max(0,Path('synthesis.log').stat().st_size-65536))
        text = log.read(65536).decode('utf-8',errors='replace')
    warnings=[]
    with Path('synthesis.log').open(errors='replace') as log:
        for line in log:
            if 'warning:' in line.lower() and len(warnings)<100:
                warnings.append(line.strip()[:2000])
    if process.returncode:
        return {'success':False,'error':'Synthesis failed. See the tool log.','log':text}
    if Path('mapped.json').stat().st_size > 64*1024*1024:
        raise ValueError('Mapped netlist exceeds the 64 MiB report limit')
    report=xc7_resources(json.loads(Path('mapped.json').read_text()),'flow_synthesis_top')
    return {'success':True,'report':{**report,'format':'flow-utilization','formatVersion':1,
        'sourceFingerprint':'sha256:'+fingerprint,'designName':design_name,'toolVersion':version,'log':text,
        'warnings':warnings,
        'diagnostics':diagnostics,'options':['-family xc7','-flatten','-noiopad','-noclkbuf']}}


if __name__ == '__main__':
    destination=Path(sys.argv[1])
    try:
        if os.name=='posix':
            import resource
            # YoWASP's first-run compiled module cache is ~168 MiB. The old
            # 128 MiB limit broke cold starts even for the version command.
            resource.setrlimit(resource.RLIMIT_FSIZE,(512*1024*1024,512*1024*1024))
        result=run(json.load(sys.stdin),sys.argv[2])
    except Exception as error:
        result={'success':False,'error':str(error)}
    destination.write_text(json.dumps(result))
