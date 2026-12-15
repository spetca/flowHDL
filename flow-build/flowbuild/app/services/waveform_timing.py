"""Sampling metadata, not a new timebase or simulation implementation."""
import json

CLOCK_PERIOD_FS = 1_000_000_000
CLOCK_FIRST_EDGE_FS = CLOCK_PERIOD_FS // 2
SETTLE_INTERVAL_FS = 1_000_000
CLOCK_PERIOD = CLOCK_PERIOD_FS / 10**15
CLOCK_PHASE = CLOCK_FIRST_EDGE_FS / 10**15
SETTLE_INTERVAL = SETTLE_INTERVAL_FS / 10**15


def annotate_vcd(content: str, sequential: bool, samples: int) -> str:
    """Keep all original VCD declarations/events; add portable inert provenance.

    Sample indices are zero-based. Sequential sample 0 is clock edge 1,
    at Amaranth's explicitly configured half-period phase, NOT at time zero.
    Combinational samples are settled observations, not fictitious clocks.
    """
    timing = {
        "version": 1,
        "kind": "clock" if sequential else "settle",
        "samplePhase": "post_edge" if sequential else "settled",
        "sampleCount": samples,
        "firstSampleFs": str(CLOCK_FIRST_EDGE_FS if sequential else SETTLE_INTERVAL_FS),
        "sampleIntervalFs": str(CLOCK_PERIOD_FS if sequential else SETTLE_INTERVAL_FS),
    }
    return "$comment flow-timing " + json.dumps(timing, separators=(",", ":")) + " $end\n" + content
