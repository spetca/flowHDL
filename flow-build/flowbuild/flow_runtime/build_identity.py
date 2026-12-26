"""Provenance for the compiler process that produced an RTL comparison."""
from functools import lru_cache
from hashlib import sha256
from importlib.metadata import PackageNotFoundError, version
from pathlib import Path
import json
import shutil

from flow_compiler.block_contracts import CATALOG_PATH
from simulator_tools import SIMULATORS


def _version(distribution):
    try:
        return version(distribution)
    except PackageNotFoundError:
        return None


@lru_cache(maxsize=1)
def compiler_identity():
    """Include local compiler edits, even between builds with the same app version."""
    backend = Path(__file__).resolve().parents[1]
    h = sha256()
    for path in sorted(path for package in ('app', 'flow_compiler', 'flow_runtime') for path in (backend / package).rglob('*.py')):
        h.update(path.relative_to(backend).as_posix().encode())
        h.update(sha256(path.read_bytes()).digest())
    h.update(CATALOG_PATH.read_bytes())
    versions = {name: _version(name) for name in ('amaranth', 'amaranth-yosys', 'cocotb')}
    h.update(json.dumps(versions, sort_keys=True).encode())
    return {'compiler': h.hexdigest(), 'versions': versions}


def tool_identity(simulator):
    """Detect replacement of local tools without starting them or storing local paths."""
    signature = []
    for name in (*SIMULATORS[simulator], 'yosys'):
        path = shutil.which(name)
        if path:
            try:
                info = Path(path).stat()
                signature.append((name, info.st_size, info.st_mtime_ns))
            except OSError:
                return None
    return sha256(json.dumps(signature).encode()).hexdigest()
