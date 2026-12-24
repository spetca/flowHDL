"""Opt-in synthesis with backend-owned tool discovery and bounded worker lifetime."""
import io
import json
import os
from pathlib import Path
import signal
import subprocess
import sys
import tempfile
import threading
from urllib.parse import urlparse

from flask import Blueprint, jsonify, request, send_file

from app.services.synthesis import ADAPTERS, options
from app.services.synthesis.tools import find_all

synthesis_bp = Blueprint('synthesis', __name__)
_slot = threading.BoundedSemaphore(1)


def execute_synthesis(payload, tools, timeout):
    env = dict(os.environ)
    env['PYTHONPATH'] = str(Path(__file__).resolve().parents[2]) + os.pathsep + env.get('PYTHONPATH', '')
    with tempfile.TemporaryDirectory(prefix='flow-synthesis-') as directory:
        result = Path(directory)/'result.json'
        process = subprocess.Popen([sys.executable, '-m', 'app.services.synthesis.worker', str(result)],
            stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
            cwd=directory, env=env, start_new_session=True)
        try:
            process.communicate(json.dumps({'request': payload, 'tools': tools}).encode(), timeout=timeout)
        except subprocess.TimeoutExpired:
            try:
                if os.name == 'posix':
                    os.killpg(process.pid, signal.SIGKILL)
                else:
                    process.kill()
            except ProcessLookupError:
                pass
            process.communicate()
            return {'success': False, 'error': f'Synthesis exceeded {timeout:g} seconds; worker stopped'}, 408
        if process.returncode or not result.exists():
            return {'success': False, 'error': 'Synthesis worker exited without a report'}, 500
        if result.stat().st_size > 1024*1024:
            return {'success': False, 'error': 'Synthesis report exceeds 1 MiB'}, 422
        value = json.loads(result.read_text())
        if value.get('success') and payload.get('kit'):
            archive = Path(directory)/'kit.zip'
            if archive.stat().st_size > 64*1024*1024:
                return {'success': False, 'error': 'The ZIP exceeds 64 MiB'}, 422
            return archive.read_bytes(), 200
        return value, 200 if value.get('success') else 422


@synthesis_bp.route('/targets', methods=['GET'])
def targets():
    """Which targets can run here. The editor reads everything else about them from the shared catalog."""
    found = []
    for adapter in ADAPTERS.values():
        available = os.name == 'posix' and find_all(adapter.tools) is not None
        reason = adapter.facts['install'] if os.name == 'posix' else 'Local synthesis currently requires macOS or Linux.'
        found.append(dict(id=adapter.id, name=adapter.facts['name'], available=available, reason=None if available else reason))
    return jsonify(targets=found)


@synthesis_bp.route('/run', methods=['POST'])
def run_synthesis():
    origin = request.headers.get('Origin')
    if origin and origin != 'null' and urlparse(origin).hostname not in ('localhost', '127.0.0.1', '::1'):
        return jsonify(success=False, error='Synthesis requires a local application origin'), 403
    # Snapshot includes the entire module hierarchy.
    request.max_content_length = 32*1024*1024
    payload = request.get_json(silent=True)
    if (not isinstance(payload, dict) or set(payload) - {'module', 'target', 'part', 'clockMHz', 'kit'}
            or not isinstance(payload.get('module'), dict) or not isinstance(payload.get('kit', False), bool)):
        return jsonify(success=False, error='Provide a graph and supported synthesis options'), 400
    try:
        adapter, part, _ = options(payload)
    except ValueError as error:
        return jsonify(success=False, error=str(error)), 400
    tools = {} if payload.get('kit') else find_all(adapter.tools)
    if not payload.get('kit') and (os.name != 'posix' or not tools):
        return jsonify(success=False, error='Required synthesis or routing tool unavailable'), 503
    if not _slot.acquire(blocking=False):
        return jsonify(success=False, error='Another synthesis is running. Retry after it finishes.'), 409
    try:
        result, status = execute_synthesis(payload, tools, adapter.timeout)
        if isinstance(result, bytes):
            return send_file(io.BytesIO(result), mimetype='application/zip', as_attachment=True, download_name=f'{part}-ooc.zip')
        return jsonify(result), status
    finally:
        _slot.release()
