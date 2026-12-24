"""Read Verilator line counters for the exported design only."""
import hashlib
import json
from pathlib import Path
import subprocess


def line_coverage(directory: Path):
    build = directory / "cosim"
    data = build / "coverage.dat"
    if not data.is_file():
        return None
    try:
        subprocess.run(["verilator_coverage", "--write-info", "lines.info", "coverage.dat"],
                       cwd=build, check=True, timeout=30, capture_output=True)
        entries = json.loads((directory / "flow.rtlmap").read_text(encoding="utf-8"))["entries"]
        sources = {e["name"]: e["sha256"] for e in entries}
        lines = {}
        source = None
        for row in (build / "lines.info").read_text().splitlines():
            if row.startswith("SF:"):
                source = Path(row[3:]).name
            elif row.startswith("DA:") and source in sources:
                number, count, *_ = row[3:].split(",")
                key = (source, int(number))
                lines[key] = lines.get(key, False) or int(count) > 0
        # Only merge runs with identical RTL and instrumented locations.
        locations = sorted(lines)
        identity = json.dumps([sources, locations], sort_keys=True).encode()
        files = {name: [] for name in sorted(sources)}
        for name, number in locations:
            files[name].append(number)
        return {"id": hashlib.sha256(identity).hexdigest(), "total": len(lines),
                "files": [{"name": name, "lines": numbers} for name, numbers in files.items()],
                "hits": [i for i, key in enumerate(locations) if lines[key]]}
    except (OSError, ValueError, subprocess.SubprocessError):
        # Missing coverage tools must not invalidate a completed comparison.
        return None
