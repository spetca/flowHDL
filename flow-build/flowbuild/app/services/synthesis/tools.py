"""Find the programs that synthesis targets run."""
import os
from pathlib import Path
import shutil

LOCAL = Path(__file__).resolve().parents[5]/'.tools'/'synthesis'/'.venv'/'bin'  # From npm run setup:synthesis.
# The environment variable that selects a program, and its names on PATH in the order to try them.
PROGRAMS = {
    'yosys': ('FLOW_SYNTH_YOSYS', ('yowasp-yosys', 'yosys')),
    'nextpnr-ecp5': ('FLOW_NEXTPNR_ECP5', ('nextpnr-ecp5', 'yowasp-nextpnr-ecp5')),
    'vivado': ('FLOW_VIVADO', ('vivado',)),
}


def _runs(path):
    return path.is_file() and os.access(path, os.X_OK)


def find(name):
    """The absolute path of a program, or None."""
    variable, names = PROGRAMS[name]
    chosen = os.environ.get(variable) or next(filter(None, map(shutil.which, names)), None)
    if not chosen:
        folders = [LOCAL]
        yosys = find('yosys') if name == 'nextpnr-ecp5' else None
        if yosys and Path(yosys).name == 'yowasp-yosys':
            folders.insert(0, Path(yosys).parent)  # The installed app can use the same YoWASP environment as the editor.
        chosen = next((folder/f'yowasp-{name}' for folder in folders if _runs(folder/f'yowasp-{name}')), None)
    if not chosen or not _runs(Path(chosen)):
        return None
    return str(Path(chosen).resolve() if name == 'yosys' else Path(chosen).absolute())


def find_all(names):
    """Paths by name, or None if one is missing."""
    paths = {name: find(name) for name in names}
    return paths if all(paths.values()) else None
