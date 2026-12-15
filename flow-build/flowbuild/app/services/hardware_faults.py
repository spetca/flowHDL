"""Fail simulation on explicit generated-hardware fault flags after actual edges."""

class HardwareFault(RuntimeError):
    def __init__(self, name, node_path, clock):
        super().__init__(f"True-dual RAM '{name}' ({'/'.join(node_path)}) has simultaneous writes to the same address at requested edge {clock}; both writes were suppressed")
        self.diagnostics = [{"code":"E_RAM_WRITE_COLLISION", "severity":"error",
            "message":str(self), "node_id":node_path[-1], "node_path":list(node_path), "clock":clock}]


def check_hardware_faults(ctx, dut, clock, path=()):
    for node_id, (signal, name) in getattr(dut, '_fault_sigs', {}).items():
        if ctx.get(signal):
            raise HardwareFault(name, (*path, node_id), clock)
    for _, child in getattr(dut, '_sub_sigs', []):
        check_hardware_faults(ctx, child, clock, (*path, child._graph_node_id))
