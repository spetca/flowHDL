"""Where a running test or RTL check is, for the process that started it. Stdlib only.

The simulator process imports this module too, so it must not load the application.
"""
import os
import time

VARIABLE = "FLOW_JOB_PROGRESS"
INTERVAL = 0.2
_WIDTH = 64


class Progress:
    """Overwrite one fixed-size line. A reader sees the old position or the new one."""
    def __init__(self, path):
        self._file = open(path, "wb", buffering=0)
        self._next = 0.0

    def __call__(self, clock, clocks):
        now = time.monotonic()
        if now >= self._next or clock >= clocks:
            self._next = now + INTERVAL
            self._file.seek(0)
            self._file.write(f"{clock} {clocks}".ljust(_WIDTH).encode())


def from_environment():
    path = os.environ.get(VARIABLE)
    try:
        return Progress(path) if path else None
    except OSError:
        return None


def read(path):
    """Return (clock, clocks), or None before the first simulated clock."""
    try:
        with open(path, "rb") as file:
            clock, clocks = map(int, file.read(_WIDTH).split())
        return clock, clocks
    except (OSError, ValueError):
        return None
