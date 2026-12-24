"""Give primitive ports their roles by ID, so the order of a port list never changes the hardware.

Validation and lowering read ports by position. A hand-edited or generated ``.flow`` file may list the same
ports, with the same wires, in another order.
"""

import re

_NAMED = {"sel": (0, 0), "a": (1, 0), "b": (1, 1), "sin": (1, 0), "cos": (1, 1), "amount": (2, 0),
          "enable": (3, 0), "reset": (3, 1), "we": (3, 0), "we_a": (3, 0), "we_b": (3, 1),
          "overflow": (3, 0), "collision": (3, 0)}


def _role(port_id: str) -> tuple[int, int] | None:
    match = re.fullmatch(r"(?:din|dout)_(\d+)", port_id)
    return (1, int(match[1])) if match else _NAMED.get(port_id)


def ordered_ports(ports: list) -> list:
    """Sort by role. A list with an ID that has no known role keeps its declared order."""
    roles = [_role(str(port.get("id", ""))) if isinstance(port, dict) else None for port in ports]
    if len(ports) < 2 or None in roles or len(set(roles)) < len(roles):
        return ports
    return [port for _, port in sorted(zip(roles, ports), key=lambda pair: pair[0])]


def with_ordered_ports(data: dict) -> dict:
    """Return a shallow copy of primitive node data. The original keeps the order its author wrote."""
    return {**data, **{key: ordered_ports(data[key]) for key in ("inputPorts", "outputPorts")
                       if isinstance(data.get(key), list)}}
