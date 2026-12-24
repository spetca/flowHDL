"""Give primitive ports their roles by ID, so the order of a port list never changes the hardware.

Validation, lowering and probes read ports by position. A hand-edited or generated ``.flow`` file may list the
same ports, with the same wires, in another order. The editor applies the same catalog roles in PortOrder.ts.
"""

import re

from flow_compiler.block_contracts import get_block_contract_catalog


def _role(port_id: str) -> tuple[int, int] | None:
    match = re.fullmatch(r"(?:din|dout)_(\d+)", port_id)
    role = (1, int(match[1])) if match else get_block_contract_catalog()["portRoles"].get(port_id)
    return tuple(role) if role else None


def has_declared_port_order(kind: str) -> bool:
    """Whether the author defines the ports: a boundary, or the interface of external HDL."""
    return kind in get_block_contract_catalog()["declaredPortOrder"]


def ordered_ports(ports: list) -> list:
    """Sort by role. Raise ValueError when an ID in a list of several ports does not identify one role."""
    if len(ports) < 2:
        return ports
    roles = [_role(port["id"]) for port in ports]
    for index, (port, role) in enumerate(zip(ports, roles)):
        if role is None:
            raise ValueError(f"port ID '{port['id']}' does not identify a role. Use IDs such as din_0, din_1 and dout_0")
        if role in roles[:index]:
            raise ValueError(f"ports '{ports[roles.index(role)]['id']}' and '{port['id']}' have the same role")
    return [port for _, port in sorted(zip(roles, ports), key=lambda pair: pair[0])]
