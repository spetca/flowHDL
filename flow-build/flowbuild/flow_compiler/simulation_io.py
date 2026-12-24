"""Drive and observe generated Amaranth hardware at explicit sample times."""
from flow_compiler.experiments import _raw
from flow_compiler.hardware_faults import (assertion_signals, check_assertions, check_hardware_faults,
                                            fault_signals)
from flow_compiler.graph_utils import expand_port, inport_signal_name, wire_labels
from flow_compiler.waveform_timing import CLOCK_PERIOD, CLOCK_PHASE, SETTLE_INTERVAL


def physical_drives(module, dut, vectors, clocks):
    """Only top-level inputs are writable. Missing pins use their initial zero."""
    nodes, edges = module["graph"]["nodes"], module["graph"]["edges"]
    labels = wire_labels(edges)
    inputs = {inport_signal_name(node, port, physical["handleId"], labels)
              for node in nodes if node["data"]["id"] == "inPort"
              for port in node["data"]["outputPorts"] for physical in expand_port(port)}
    drives = []
    for name, samples in vectors.items():
        if name not in inputs or name not in dut._sigs:
            raise ValueError(f"Unknown hardware input {name!r}")
        if not isinstance(samples, list) or len(samples) > clocks:
            raise ValueError(f"Input {name!r} requires an array no longer than the run")
        signal = dut._sigs[name]
        shape = signal.shape()
        channel = {"width": shape.width, "signed": shape.signed}
        values = []
        for index, sample in enumerate(samples, 1):
            try:
                values.append(_raw(sample, channel, "raw"))
            except ValueError as error:
                raise ValueError(f"Input {name!r}, sample {index}: {error}") from error
        drives.append((signal, values))
    return drives


async def sample_periods(ctx, dut, drives, sequential, resets, clocks, phase, elapsed=0):
    """Yield observations before and/or after each edge without re-driving at sample time.

    Failures count the ``elapsed`` clocks of earlier requests of the same session.
    """
    faults, assertions = fault_signals(dut), assertion_signals(dut)
    for index in range(max(1, clocks)):
        if index:
            # Drive on the falling edge. A combinational observation has no edge,
            # so drive halfway between the declared settle times instead.
            await ctx.delay(CLOCK_PERIOD - CLOCK_PHASE if sequential else SETTLE_INTERVAL / 2)
        for signal, values in drives:
            if index < len(values):  # Physical vectors hold their last value.
                ctx.set(signal, values[index])
        if sequential:
            ctx.set(dut.rst, int(resets[index]) if index < len(resets) else 0)
        if not sequential or phase != "post_edge":
            await ctx.delay(SETTLE_INTERVAL if sequential or not index else SETTLE_INTERVAL / 2)
        if phase == "pre_edge" or phase == "vectors" or (phase == "held" and not index):
            yield index, "pre_edge"
        if clocks == 0:
            return  # Looking at a design is not a sample.
        # Reset turns assertions off. Without a clock, every requested sample is checked.
        in_reset = sequential and index < len(resets) and resets[index]
        if assertions and not in_reset:
            check_assertions(ctx, assertions, elapsed + index + 1)
        if sequential:
            await ctx.tick()
            check_hardware_faults(ctx, faults, elapsed + index + 1)
        if phase in ("post_edge", "held") or (phase == "vectors" and index == clocks - 1):
            yield index + 1, "post_edge"
