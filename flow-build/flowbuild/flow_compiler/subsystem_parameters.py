"""Parameters of a subsystem: values that each instance sets and that the blocks inside it use.

An instance states them like any block states its parameters, as `params`. A block inside, or a subsystem inside,
takes one by name: `{"id": "gain", "parameter": "SCALE", "value": 3}`. The value beside the name is a copy for
readers that show the block on its own. Binding replaces it, so every later step sees plain values.

A name reaches the blocks directly inside its subsystem. To go deeper, the inner subsystem takes the value as a
parameter of its own. The parameters of the design itself reach its top-level blocks in the same way.
"""
from __future__ import annotations

from collections.abc import Callable
import math
import re

NAME = re.compile(r"[A-Za-z_][A-Za-z0-9_]{0,63}")
Report = Callable[[str, str, "tuple[str, ...]"], None]


def _number(value) -> bool:
    return type(value) is int or type(value) is float and math.isfinite(value)


def _declared(params, path, report: Report) -> dict:
    """The values by name. Report a declaration that no block could use."""
    if params is None:
        return {}
    if not isinstance(params, list):
        report("E_SUBSYSTEM_PARAMETER_INVALID", "Subsystem parameters must be an array", path)
        return {}
    values = {}
    for item in params:
        name = item.get("id") if isinstance(item, dict) else None
        if not isinstance(name, str) or not NAME.fullmatch(name):
            report("E_SUBSYSTEM_PARAMETER_INVALID",
                   "A subsystem parameter needs a name of letters, digits and underscores that does not start with a digit", path)
            continue
        value = item.get("value")
        if name in values:
            report("E_SUBSYSTEM_PARAMETER_INVALID", f"Subsystem parameter '{name}' is declared more than once", path)
            continue
        values[name] = value
        if type(value) not in (bool, str) and not _number(value):
            report("E_SUBSYSTEM_PARAMETER_INVALID", f"Subsystem parameter '{name}' must be a number, text or true/false", path)
            continue
        low, high = item.get("min"), item.get("max")
        if any(limit is not None and not _number(limit) for limit in (low, high)):
            report("E_SUBSYSTEM_PARAMETER_INVALID", f"The limits of subsystem parameter '{name}' must be numbers", path)
        elif (low is not None or high is not None) and not (
                _number(value) and (low is None or value >= low) and (high is None or value <= high)):
            limits = " and ".join(text for text in (low is not None and f"at least {low}", high is not None and f"at most {high}") if text)
            report("E_SUBSYSTEM_PARAMETER_RANGE", f"Subsystem parameter '{name}' must be {limits}", path)
    return values


def _bind(params, scope: dict, path, block: str, report: Report) -> None:
    for item in params if isinstance(params, list) else ():
        if not isinstance(item, dict) or "parameter" not in item:
            continue
        name = item["parameter"]
        if not isinstance(name, str) or name not in scope:
            report("E_SUBSYSTEM_PARAMETER_UNKNOWN", f"Parameter '{item.get('id')}' of block '{block}' uses {name!r}, "
                   "which the subsystem around it does not declare", path)
        else:
            item["value"] = scope[name]


def bind_parameters(module: dict, report: Report) -> None:
    """Give every block the value of the subsystem parameter that it names, from the outside in."""
    def visit(graph, params, path):
        scope = _declared(params, path, report)
        for node in graph["nodes"]:
            data, inside = node["data"], (*path, node["id"])
            _bind(data.get("params"), scope, inside, data.get("name", node["id"]), report)
            if isinstance(data.get("graph"), dict):
                visit(data["graph"], data.get("params"), inside)

    visit(module["graph"], module.get("params"), ())
