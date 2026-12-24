"""Give primitive ports their roles by ID, so the order of a port list never changes the hardware.

Validation, lowering and probes read ports by position. A hand-edited or generated ``.flow`` file may list the
same ports, with the same wires, in another order.
"""

import re

# These ports are defined by their author: a boundary, or the interface of external HDL.
DECLARED_ORDER_KINDS = {"inPort", "outPort", "blackbox"}

_NAMED = {"sel": (0, 0), "a": (1, 0), "b": (1, 1), "sin": (1, 0), "cos": (1, 1), "amount": (2, 0),
          "enable": (3, 0), "reset": (3, 1), "we": (3, 0), "we_a": (3, 0), "we_b": (3, 1),
          "overflow": (3, 0), "collision": (3, 0)}


def _role(port_id: str) -> tuple[int, int] | None:
    match = re.fullmatch(r"(?:din|dout)_(\d+)", port_id)
    return (1, int(match[1])) if match else _NAMED.get(port_id)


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
