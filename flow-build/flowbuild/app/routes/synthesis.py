"""Opt-in synthesis with backend-owned tool discovery and bounded worker lifetime."""
import io
import os
import threading
from urllib.parse import urlparse

from flask import Blueprint, jsonify, request, send_file

from flow_runtime.synthesis import ADAPTERS, options
from flow_runtime.synthesis.execution import execute_synthesis
from flow_runtime.synthesis.tools import find_all

synthesis_bp = Blueprint('synthesis', __name__)
_slot = threading.BoundedSemaphore(1)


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
