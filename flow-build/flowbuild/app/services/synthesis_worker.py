"""One isolated, allowlisted local synthesis; invoked only by the backend."""
import hashlib
from zipfile import ZipFile, ZIP_DEFLATED
from app.services.timing import (TOP, CAPACITIES, Origins, hierarchy, nextpnr_result, options,
                                 structural, vivado_result, vivado_script)
import json
import os
from pathlib import Path
import subprocess
import sys

from app.services.ir_schema import normalize_and_validate_ir
from app.services.hdl_generator import generate_validated_amaranth
from app.services.hdl_generator.graph_utils import to_class_name
from app.services.synthesis_report import xc7_resources


def run(payload, tool):
    # No external HDL/includes or user commands in this first synthesis surface.
    def check(graph):
        for node in graph.get('nodes', []):
            if node['data'].get('id') == 'blackbox' and 'graph' not in node['data']:
                raise ValueError('External HDL black boxes are not supported by local synthesis yet')
            if 'graph' in node['data']: check(node['data']['graph'])
    check(payload['module']['graph'])
    module, diagnostics = normalize_and_validate_ir(payload['module'])
    design_name=module.get('name','flow_module')
    fingerprint = hashlib.sha256(json.dumps(module,sort_keys=True,separators=(',',':')).encode()).hexdigest()
    # Fixed internal top keeps user strings out of tool command syntax.
    module['name'] = 'flow_synthesis_top'
    source, extras, registry, instances = generate_validated_amaranth(module)
    if extras: raise ValueError('Extra HDL files are not supported by local synthesis yet')
    from app.routes.generate_hdl import _verilog_files
    files = _verilog_files(source,to_class_name(module['name']),registry,module['name'],instances,module)
    if not files: raise ValueError('Verilog conversion produced no design')
    for index, file in enumerate(files):
        Path(f'input_{index}.v').write_text(file['content'])
    target, part, mhz = options(payload)
    inputs = [f'input_{i}.v' for i in range(len(files))]
    if target=='vivado':
        Path('run.tcl').write_text(vivado_script(part,mhz))
        if payload.get('kit'):
            with ZipFile('vivado.zip','w',ZIP_DEFLATED) as kit:
                for name in inputs+['run.tcl']:
                    kit.write(name)
                kit.writestr('README.txt',f'Extract all files and run vivado -mode batch -source run.tcl here.\n{part}, {mhz} MHz, single-clock OOC. See timing.rpt, hierarchy.rpt and utilization.rpt.\nSource SHA256 {fingerprint}\n')
            return {'success':True}
    origins = Origins(module)
    version = []
    warnings = []
    def invoke(command):
        with Path('synthesis.log').open('ab') as log:
            proc = subprocess.run(command,stdout=log,stderr=subprocess.STDOUT)
        if proc.returncode:
            raise ValueError(Path(command[0]).name+' failed. See synthesis log.')
    def netlist(name):
        if Path(name).stat().st_size>256*1024*1024:
            raise ValueError('Mapped netlist exceeds 256 MiB')
        return json.loads(Path(name).read_text())
    def synth(script):
        Path('run.ys').write_text('read_verilog '+' '.join(inputs)+'\n'+script+'\ncheck -assert\nwrite_json mapped.json\n')
        invoke([tool,'-T','-s','run.ys'])
        return netlist('mapped.json')
    try:
        if target=='vivado':
            invoke([tool,'-mode','batch','-source','run.tcl','-nojournal','-nolog'])
            report=vivado_result(1000/mhz,origins,part)
            with Path('synthesis.log').open(errors='replace') as log:
                version.append(next((line.strip() for line in log if 'Vivado v' in line),'Vivado'))
        else:
            version.append(subprocess.check_output([tool,'-V'],text=True,timeout=30).strip())
            if target=='ecp5':
                router=sys.argv[3]
                synth('synth_ecp5 -top flow_synthesis_top -noiopad')
                invoke([router,'--85k','--package','CABGA381','--speed','6','--out-of-context',
                        '--json','mapped.json','--freq',str(mhz),'--report','route.json','--timing-allow-fail'])
                report=nextpnr_result(netlist('route.json'),mhz,origins)
                version.append(Path(router).name)
            else:
                script='synth_xilinx -family xc7 -top flow_synthesis_top -noiopad -noclkbuf'
                flat=synth(script+' -flatten')
                report=xc7_resources(flat,TOP)
                report.update(capacity=CAPACITIES[part], paths=structural(flat,origins))
                del flat
                if origins.instances:
                    try:
                        report['hierarchy']=hierarchy(synth(script),origins)
                    except ValueError as exc:
                        warnings.append('Separate hierarchy estimate unavailable: '+str(exc))
        report.update(device=part,clockMHz=mhz,toolVersion=' / '.join(version),
                      format='flow-utilization',formatVersion=1,sourceFingerprint='sha256:'+fingerprint,
                      designName=design_name,warnings=warnings,timingVerified=False,
                      diagnostics=diagnostics,target=target)
        result={'success':True,'report':report}
    except (ValueError,OSError,subprocess.SubprocessError) as exc:
        result={'success':False,'error':str(exc)}
        report=result
    if Path('synthesis.log').exists():
        with Path('synthesis.log').open(errors='replace') as log:
            for line in log:
                if 'warning:' in line.lower() and len(warnings)<50:
                    warnings.append(line.strip()[:500])
        with Path('synthesis.log').open('rb') as log:
            log.seek(max(0,Path('synthesis.log').stat().st_size-65536))
            report['log']=log.read(65536).decode('utf-8',errors='replace')
    return result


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
