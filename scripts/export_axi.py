"""Export the same DIFI hardware ZIP as the Flow editor."""
import argparse
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "flow-build/flowbuild"))
from app import create_app
from app.services.difi_axis import PROFILES


def export(profile, width, cdc, lanes=1):
    module = json.loads((ROOT / "flow-hdl/public/ip/difi_core.json").read_text(encoding="utf8"))
    response = create_app().test_client().post("/api/generate-hdl/", json={
        "module": module, "axi": dict(profile=profile, width=width, cdc=cdc, lanes=lanes)})
    if response.status_code != 200:
        raise RuntimeError(response.get_data(as_text=True))
    return response.data


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--profile", choices=PROFILES, default="difi_subsystem")
    parser.add_argument("--width", type=int, choices=(32, 64, 128), default=32)
    parser.add_argument("--lanes", type=int, choices=(1, 2), default=1, help="Two I/Q lanes require --width 64")
    parser.add_argument("--async-packets", action="store_true")
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    data = export(args.profile, args.width, args.async_packets, args.lanes)
    with args.output.open("xb") as output:
        output.write(data)
