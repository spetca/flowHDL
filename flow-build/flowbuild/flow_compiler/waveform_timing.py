"""Sampling metadata, not a new timebase or simulation implementation."""
import json

CLOCK_PERIOD_FS = 1_000_000_000
CLOCK_FIRST_EDGE_FS = CLOCK_PERIOD_FS // 2
SETTLE_INTERVAL_FS = 1_000_000
CLOCK_PERIOD = CLOCK_PERIOD_FS / 10**15
CLOCK_PHASE = CLOCK_FIRST_EDGE_FS / 10**15
SETTLE_INTERVAL = SETTLE_INTERVAL_FS / 10**15


def annotate_vcd(content: str, sequential: bool, samples: int, sample_phase: str = "post_edge") -> str:
    """Keep all original VCD declarations/events; add portable inert provenance.

    Sequential samples start at the first rising edge by default. Vectors
    can instead sample at the settled start of each period.
    Combinational samples are settled observations, not fictitious clocks.
    """
    first = CLOCK_FIRST_EDGE_FS if sequential and sample_phase == "post_edge" else SETTLE_INTERVAL_FS
    timing = {
        "version": 1,
        "kind": "clock" if sequential else "settle",
        "samplePhase": sample_phase if sequential else "settled",
        "sampleCount": samples,
        "firstSampleFs": str(first),
        "sampleIntervalFs": str(CLOCK_PERIOD_FS if sequential else SETTLE_INTERVAL_FS),
    }
    return "$comment flow-timing " + json.dumps(timing, separators=(",", ":")) + " $end\n" + content
