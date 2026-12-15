"""Opt-in synthesis with backend-owned tool discovery and bounded worker lifetime."""
import json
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


def synthesis_tool():
    local_tool=Path(__file__).resolve().parents[4]/'.tools'/'synthesis'/'.venv'/'bin'/'yowasp-yosys'
    candidate=(os.environ.get('FLOW_SYNTH_YOSYS') or shutil.which('yowasp-yosys')
        or shutil.which('yosys') or str(local_tool))
    return str(Path(candidate).resolve()) if candidate and os.path.isfile(candidate) and os.access(candidate,os.X_OK) else None


def execute_synthesis(payload,tool,timeout=120):
    env=dict(os.environ)
    env['PYTHONPATH']=str(Path(__file__).resolve().parents[2])+os.pathsep+env.get('PYTHONPATH','')
    with tempfile.TemporaryDirectory(prefix='flow-synthesis-') as directory:
        result=Path(directory)/'result.json'
        process=subprocess.Popen([sys.executable,'-m','app.services.synthesis_worker',str(result),tool],
            stdin=subprocess.PIPE,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,
            cwd=directory,env=env,start_new_session=True)
        try:
            process.communicate(json.dumps(payload).encode(),timeout=timeout)
        except subprocess.TimeoutExpired:
            try: os.killpg(process.pid,signal.SIGKILL)
            except ProcessLookupError: pass
            process.communicate()
            return {'success':False,'error':f'Synthesis exceeded {timeout:g} seconds; worker stopped'},408
        if process.returncode or not result.exists():
            return {'success':False,'error':'Synthesis worker exited without a report'},500
        if result.stat().st_size>1024*1024:
            return {'success':False,'error':'Synthesis report exceeds 1 MiB'},422
        value=json.loads(result.read_text())
        return value,200 if value.get('success') else 422


@synthesis_bp.route('/targets',methods=['GET'])
def targets():
    available=os.name=='posix' and synthesis_tool() is not None
    return jsonify({'targets':[{'id':'xc7','name':'Xilinx 7-series (family)',
        'available':available,'qualification':'RAM mapping qualified; timing unverified',
        'reason':None if available else 'Set the full Yosys executable in Settings → FPGA synthesis, then restart Flow. Alternatively use FLOW_SYNTH_YOSYS or PATH. POSIX hosts only for now.'}]})


@synthesis_bp.route('/run',methods=['POST'])
def run_synthesis():
    origin=request.headers.get('Origin')
    if origin and origin!='null' and urlparse(origin).hostname not in ('localhost','127.0.0.1','::1'):
        return jsonify({'success':False,'error':'Synthesis requires a local application origin'}),403
    if request.content_length and request.content_length>2*1024*1024:
        return jsonify({'success':False,'error':'Design exceeds 2 MiB'}),413
    payload=request.get_json(silent=True)
    if (not isinstance(payload,dict) or set(payload)-{'module','target'}
            or payload.get('target')!='xc7' or not isinstance(payload.get('module'),dict)):
        return jsonify({'success':False,'error':'Provide a module and supported target xc7; custom commands are not accepted'}),400
    tool=synthesis_tool()
    if os.name!='posix' or not tool:
        return jsonify({'success':False,'error':'Full FPGA synthesis tool is unavailable on this backend'}),503
    if not _slot.acquire(blocking=False):
        return jsonify({'success':False,'error':'Another synthesis is running; retry after it finishes'}),409
    try:
        result,status=execute_synthesis(payload,tool)
        return jsonify(result),status
    finally: _slot.release()
