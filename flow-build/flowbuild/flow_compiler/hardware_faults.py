"""Stop a simulation on a failed assertion or on a fault that the generated hardware reports."""


class HardwareFault(RuntimeError):
    """One or more blocks reported a failure on the same clock."""

    def __init__(self, diagnostics: list[dict]):
        super().__init__("; ".join(item["message"] for item in diagnostics))
        self.diagnostics = diagnostics


def _diagnostic(code, message, node_path, clock) -> dict:
    return {"code": code, "severity": "error", "message": message, "node_id": node_path[-1],
            "node_path": list(node_path), "clock": clock}


def _tables(dut, attribute, path=(), parents=()):
    """Yield the path of IDs, the names of the subsystems around the block, and its entry."""
    for node_id, entry in getattr(dut, attribute, {}).items():
        yield (*path, node_id), parents, entry
    for _, child in getattr(dut, "_sub_sigs", []):
        yield from _tables(child, attribute, (*path, child._graph_node_id), (*parents, child._graph_node_name))


def check_hardware_faults(ctx, faults, clock) -> None:
    """Read fault flags, which registers hold after a clock edge."""
    failed = [_diagnostic("E_RAM_WRITE_COLLISION",
        f"True-dual RAM '{name}' ({'/'.join(path)}) has simultaneous writes to the same address at requested edge {clock}; "
        "both writes were suppressed", path, clock) for path, _, (signal, name) in faults if ctx.get(signal)]
    if failed:
        raise HardwareFault(failed)


def check_assertions(ctx, assertions, clock) -> None:
    """Read assertion conditions as a register would see them, just before a clock edge."""
    failed = [_diagnostic("E_ASSERTION", f"Assertion '{'/'.join((*parents, name))}' failed at clock {clock} (sample index {clock - 1})"
        + (f": {message}" if message else ""), path, clock)
        for path, parents, (signal, name, message) in assertions if not ctx.get(signal)]
    if failed:
        raise HardwareFault(failed)


def fault_signals(dut) -> list:
    return list(_tables(dut, "_fault_sigs"))


def assertion_signals(dut) -> list:
    return list(_tables(dut, "_assertions"))
