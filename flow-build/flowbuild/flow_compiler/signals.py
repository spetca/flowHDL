"""The format of a signal.

A port's ``signal`` descriptor is the only statement of its format. Most of the compiler reads it as a
``Format``. This module alone reads the five port fields that stated the format in files before 0.8.
"""
from __future__ import annotations

from typing import NamedTuple

OLD_FIELDS = ("widthValue", "signed", "parallelization", "dataType", "fractionBits")
FLOAT_WIDTHS = {"binary16": 16, "binary32": 32, "binary64": 64}


class Format(NamedTuple):
    """The format of each real or imaginary component, and how many samples arrive on a clock."""
    width: int
    fraction: int = 0
    signed: bool = True
    complex: bool = False
    lanes: int = 1
    kind: str = "integer"  # "integer", "fixed" or "float"


def fmt(width: int, fraction: int = 0, signed: bool = True, complex: bool = False, lanes: int = 1) -> Format:
    """An integer format, or a fixed-point one if it has fraction bits."""
    return Format(width, fraction, signed, complex, lanes, "fixed" if fraction else "integer")


def descriptor(form: Format) -> dict:
    """The descriptor of a scalar signal. Equal formats always give equal descriptors."""
    if form.kind == "float":
        names = {width: name for name, width in FLOAT_WIDTHS.items()}
        scalar = {"kind": "float", "format": names.get(form.width, f"unsupported-{form.width}")}
    elif form.kind == "fixed" and (form.fraction or not form.complex):
        scalar = {"kind": "fixed", "signed": form.signed, "width": form.width, "fractionWidth": form.fraction}
    else:
        scalar = {"kind": "integer", "signed": form.signed, "width": form.width}
    return {"type": {"scalar": scalar, "complexity": "complex" if form.complex else "real", "shape": []},
            "timing": {"samplesPerCycle": form.lanes}}


def signal_format(signal: dict) -> Format:
    """Read a valid descriptor."""
    scalar = signal["type"]["scalar"]
    shared = {"complex": signal["type"]["complexity"] == "complex", "lanes": signal["timing"]["samplesPerCycle"],
              "kind": scalar["kind"]}
    if scalar["kind"] == "float":
        return Format(FLOAT_WIDTHS[scalar["format"]], **shared)
    return Format(scalar["width"], scalar.get("fractionWidth", 0), scalar["signed"], **shared)


def port_format(port: dict) -> Format:
    return signal_format(port["signal"])


def make_port(name: str, form: Format, **more) -> dict:
    return {"id": name, "name": name, "minWidth": 1, "maxWidth": 512, "signal": descriptor(form), **more}


def with_format(port: dict, **changes) -> dict:
    return {**port, "signal": descriptor(port_format(port)._replace(**changes))}


def _require_object(value, keys: set[str], name: str) -> dict:
    if not isinstance(value, dict):
        raise ValueError(f"A signal descriptor requires a {name} object")
    if unknown := value.keys() - keys:
        raise ValueError(f"Unsupported entry {sorted(map(str, unknown))[0]!r} in the {name} of a signal descriptor")
    return value


def checked_descriptor(signal) -> dict:
    """Return an untrusted descriptor in its only spelling, or raise ValueError. The shape is kept for the caller."""
    signal = _require_object(signal, {"type", "timing"}, "signal")
    kind = _require_object(signal.get("type"), {"scalar", "complexity", "shape"}, "type")
    timing = _require_object(signal.get("timing"), {"samplesPerCycle"}, "timing")
    scalar = kind.get("scalar")
    name = scalar.get("kind") if isinstance(scalar, dict) else None
    keys = {"integer": {"width", "signed"}, "fixed": {"width", "signed", "fractionWidth"}, "float": {"format"}}
    if not isinstance(name, str) or name not in keys:
        raise ValueError(f"Signal kind must be integer, fixed or float, not {name!r}")
    _require_object(scalar, keys[name] | {"kind"}, "scalar")
    if keys[name] - scalar.keys():
        raise ValueError(f"A signal of kind {name} requires {' and '.join(sorted(keys[name]))}")
    if kind.get("complexity") not in ("real", "complex") or not isinstance(kind.get("shape"), list):
        raise ValueError("Signal complexity must be real or complex, and shape must be an array")
    if name == "float" and (not isinstance(scalar["format"], str) or scalar["format"] not in FLOAT_WIDTHS):
        raise ValueError("Unsupported floating-point format")
    if "samplesPerCycle" not in timing:
        raise ValueError("The timing of a signal descriptor requires samplesPerCycle")
    form = signal_format(signal)
    if (type(form.width) is not int or form.width < 1 or type(form.signed) is not bool or type(form.fraction) is not int
            or type(form.lanes) is not int):
        raise ValueError("Expected a positive integer width, boolean signed, integer fraction width and lane count")
    result = descriptor(form)
    result["type"]["shape"] = kind["shape"]
    return result


def from_old_fields(port: dict) -> dict:
    """The descriptor that a port's own fields stated in files before 0.8."""
    kind, fraction = port.get("dataType", "int"), port.get("fractionBits", 0)
    if kind not in ("int", "fixed", "complex", "float"):
        raise ValueError(f"Unsupported data type {kind!r}")
    if type(fraction) is not int:
        raise ValueError("Expected integer fraction bits")
    form = fmt(port.get("widthValue", 16), fraction, port.get("signed", True), kind == "complex",
               port.get("parallelization", 1))
    if kind in ("fixed", "float"):
        form = form._replace(kind=kind)
    elif kind == "int":
        form = form._replace(kind="integer")
    return checked_descriptor(descriptor(form))


def upgraded_port(port: dict) -> dict:
    """A port of a saved file with a descriptor only. Fields of its own win, as they did in the editor that wrote them."""
    if not any(key in port for key in OLD_FIELDS):
        return port
    # A descriptor is checked even if the fields state everything, so that nothing invalid disappears.
    signal, stated = port.get("signal"), {}
    if signal is not None:
        stated = to_old_fields(signal_format(checked_descriptor(signal)))
    return {**without_old_fields(port), "signal": from_old_fields({**stated, **port})}


def to_old_fields(form: Format) -> dict:
    return {"widthValue": form.width, "signed": form.signed, "parallelization": form.lanes, "fractionBits": form.fraction,
            "dataType": "complex" if form.complex else {"integer": "int"}.get(form.kind, form.kind)}


def without_old_fields(port: dict) -> dict:
    return {key: value for key, value in port.items() if key not in OLD_FIELDS}
