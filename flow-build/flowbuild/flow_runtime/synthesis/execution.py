"""Run one synthesis in a process of its own, with a limit on its time and on what it returns."""
import json
import os
from pathlib import Path
import signal
import subprocess
import sys
import tempfile


def execute_synthesis(payload, tools, timeout):
    env = dict(os.environ)
    env['PYTHONPATH'] = str(Path(__file__).resolve().parents[2]) + os.pathsep + env.get('PYTHONPATH', '')
    with tempfile.TemporaryDirectory(prefix='flow-synthesis-') as directory:
        result = Path(directory)/'result.json'
        process = subprocess.Popen([sys.executable, '-m', 'flow_runtime.synthesis.worker', str(result)],
            stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
            cwd=directory, env=env, start_new_session=True)
        try:
            process.communicate(json.dumps({'request': payload, 'tools': tools}).encode(), timeout=timeout)
        except BaseException as error:  # Also when the user stops the command. The worker has a session of its own.
            try:
                if os.name == 'posix':
                    os.killpg(process.pid, signal.SIGKILL)
                else:
                    process.kill()
            except ProcessLookupError:
                pass
            process.communicate()
            if not isinstance(error, subprocess.TimeoutExpired):
                raise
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
