"""Install verified upstream viewer assets for local development."""
from argparse import ArgumentParser
from hashlib import sha256
import json
from pathlib import Path

parser = ArgumentParser(description=__doc__)
parser.add_argument("directory", type=Path, help="Folder containing the pinned surfer.js and surfer_bg.wasm")
args = parser.parse_args()
vendor = Path(__file__).resolve().parents[1] / "flow-hdl/public/vendor/surfer"
manifest = json.loads((vendor / "PROVENANCE.json").read_text())
files = {}
for name in ("surfer.js", "surfer_bg.wasm"):
    data = (args.directory / name).read_bytes()
    if sha256(data).hexdigest() != manifest["sha256"][name]:
        parser.error(f"Unexpected checksum for {name}. Check the version in PROVENANCE.json.")
    files[name] = data
for name, data in files.items():
    (vendor / name).write_bytes(data)
print("Installed the local Surfer viewer. Restart Flow or rebuild the renderer.")
