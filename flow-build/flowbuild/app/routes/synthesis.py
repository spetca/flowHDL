"""Opt-in synthesis with backend-owned tool discovery and bounded worker lifetime."""
import json
import io
from flask import send_file
from app.services.timing import PARTS, ECP, options
import os
from pathlib import Path
import shutil
import signal
import subprocess
import sys
import tempfile
import threading
from urllib.parse import urlparse

from flask import Blueprint, jsonify, request

synthesis_bp=Blueprint('synthesis',__name__)
_slot=threading.BoundedSemaphore(1)


BIN=Path(__file__).resolve().parents[4]/'.tools'/'synthesis'/'.venv'/'bin'


def synthesis_tool():
    local_tool=BIN/'yowasp-yosys'
    candidate=(os.environ.get('FLOW_SYNTH_YOSYS') or shutil.which('yowasp-yosys')
        or shutil.which('yosys') or str(local_tool))
    return str(Path(candidate).resolve()) if candidate and os.path.isfile(candidate) and os.access(candidate,os.X_OK) else None


def execute_synthesis(payload,tool,timeout=120,router=None):
    env=dict(os.environ)
    env['PYTHONPATH']=str(Path(__file__).resolve().parents[2])+os.pathsep+env.get('PYTHONPATH','')
    with tempfile.TemporaryDirectory(prefix='flow-synthesis-') as directory:
        result=Path(directory)/'result.json'
        process=subprocess.Popen([sys.executable,'-m','app.services.synthesis_worker',str(result),tool,router or ''],
            stdin=subprocess.PIPE,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,
            cwd=directory,env=env,start_new_session=True)
        try:
            process.communicate(json.dumps(payload).encode(),timeout=timeout)
        except subprocess.TimeoutExpired:
            try:
                if os.name=='posix': os.killpg(process.pid,signal.SIGKILL)
                else: process.kill()
            except ProcessLookupError: pass
            process.communicate()
            return {'success':False,'error':f'Synthesis exceeded {timeout:g} seconds; worker stopped'},408
        if process.returncode or not result.exists():
            return {'success':False,'error':'Synthesis worker exited without a report'},500
        if result.stat().st_size>1024*1024:
            return {'success':False,'error':'Synthesis report exceeds 1 MiB'},422
        value=json.loads(result.read_text())
        if value.get('success') and payload.get('kit'):
            archive=Path(directory)/'vivado.zip'
            if archive.stat().st_size>64*1024*1024:
                return {'success':False,'error':'Vivado ZIP exceeds 64 MiB'},422
            return archive.read_bytes(),200
        return value,200 if value.get('success') else 422


def tools():
    yosys = synthesis_tool()
    def locate(var,*names):
        value=os.environ.get(var) or next((shutil.which(n) for n in names if shutil.which(n)),None)
        if not value and var=='FLOW_NEXTPNR_ECP5':
            # The installed app can use the same YoWASP environment as the editor.
            value=BIN/'yowasp-nextpnr-ecp5'
            if yosys and Path(yosys).name=='yowasp-yosys':
                sibling=Path(yosys).with_name('yowasp-nextpnr-ecp5')
                if sibling.is_file() and os.access(sibling,os.X_OK):
                    value=sibling
        return str(Path(value).absolute()) if value and os.path.isfile(value) and os.access(value,os.X_OK) else None
    return yosys,locate('FLOW_VIVADO','vivado'),locate('FLOW_NEXTPNR_ECP5','nextpnr-ecp5','yowasp-nextpnr-ecp5')


@synthesis_bp.route('/targets',methods=['GET'])
def targets():
    yosys,vivado,router=tools()
    def item(key,name,available,reason):
        enabled=os.name=='posix' and bool(available)
        return dict(id=key,name=name,available=enabled,reason=None if enabled else
                    reason if os.name=='posix' else 'Local synthesis currently requires macOS or Linux.')
    return jsonify(targets=[
        item('xc7','Artix-7 / Kintex-7 · Yosys estimate',yosys,'Select Yosys in Settings → FPGA synthesis and restart Flow.'),
        item('vivado','Vivado · Out of context',vivado,'Select Vivado in Settings → FPGA synthesis and restart Flow, or download the run for another machine.'),
        item('ecp5','ECP5 · nextpnr OOC',yosys and router,'Install Yosys and nextpnr-ecp5 on PATH or set FLOW_NEXTPNR_ECP5.')],
        parts=list(PARTS),ecp5Part=ECP)


@synthesis_bp.route('/run',methods=['POST'])
def run_synthesis():
    origin=request.headers.get('Origin')
    if origin and origin!='null' and urlparse(origin).hostname not in ('localhost','127.0.0.1','::1'):
        return jsonify(success=False,error='Synthesis requires a local application origin'),403
    # Snapshot includes the entire module hierarchy.
    request.max_content_length=32*1024*1024
    payload=request.get_json(silent=True)
    if (not isinstance(payload,dict) or set(payload)-{'module','target','part','clockMHz','kit'}
            or not isinstance(payload.get('module'),dict)
            or not isinstance(payload.get('kit',False),bool)
            or (payload.get('kit') and payload.get('target')!='vivado')):
        return jsonify(success=False,error='Provide a graph and supported synthesis options'),400
    try:
        target,part,_=options(payload)
    except ValueError as exc:
        return jsonify(success=False,error=str(exc)),400
    yosys,vivado,router=tools()
    tool=vivado if target=='vivado' else yosys
    if not payload.get('kit') and (os.name!='posix' or not tool or (target=='ecp5' and not router)):
        return jsonify(success=False,error='Required synthesis or routing tool unavailable'),503
    if not _slot.acquire(blocking=False):
        return jsonify(success=False,error='Another synthesis is running. Retry after it finishes.'),409
    try:
        result,status=execute_synthesis(payload,tool or '',timeout=1800 if target=='vivado' else 600,router=router)
        if isinstance(result,bytes):
            return send_file(io.BytesIO(result),mimetype='application/zip',as_attachment=True,download_name=f'{part}-ooc.zip')
        return jsonify(result),status
    finally:
        _slot.release()
