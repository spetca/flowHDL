"""Canonical numeric, complexity, shape, and throughput inference rules."""

from __future__ import annotations


def _numeric_shape(scalar: dict) -> dict:
    kind = scalar.get("kind")
    if kind == "bool":
        return {"signed": False, "width": 1, "fraction": 0, "fixed": False}
    if kind == "integer":
        return {"signed": scalar["signed"], "width": scalar["width"], "fraction": 0, "fixed": False}
    if kind == "fixed":
        return {
            "signed": scalar["signed"], "width": scalar["width"],
            "fraction": scalar["fractionWidth"], "fixed": True,
        }
    if kind == "float":
        raise ValueError("Floating-point inference is not supported yet")
    raise ValueError(f"Unsupported scalar kind: {kind!r}")


def _assert_compatible_flow(a: dict, b: dict) -> None:
    if a["type"]["shape"] != b["type"]["shape"]:
        raise ValueError(f"Signal shape mismatch: {a['type']['shape']} != {b['type']['shape']}")
    a_spc = a["timing"]["samplesPerCycle"]
    b_spc = b["timing"]["samplesPerCycle"]
    if a_spc != b_spc:
        raise ValueError(f"Samples-per-cycle mismatch: {a_spc} != {b_spc}")


def _result(a: dict, b: dict, scalar: dict) -> dict:
    return {
        "type": {
            "scalar": scalar,
            "complexity": "complex" if "complex" in (
                a["type"]["complexity"], b["type"]["complexity"]
            ) else "real",
            "shape": list(a["type"]["shape"]),
        },
        "timing": dict(a["timing"]),
    }


def infer_add(a: dict, b: dict) -> dict:
    _assert_compatible_flow(a, b)
    left, right = _numeric_shape(a["type"]["scalar"]), _numeric_shape(b["type"]["scalar"])
    signed = left["signed"] or right["signed"]
    fraction = max(left["fraction"], right["fraction"])
    left_bits = left["width"] - left["fraction"] + (1 if signed and not left["signed"] else 0)
    right_bits = right["width"] - right["fraction"] + (1 if signed and not right["signed"] else 0)
    width = fraction + max(left_bits, right_bits) + 1
    fixed = left["fixed"] or right["fixed"] or fraction != 0
    scalar = ({"kind": "fixed", "signed": signed, "width": width, "fractionWidth": fraction}
              if fixed else {"kind": "integer", "signed": signed, "width": width})
    return _result(a, b, scalar)


def infer_multiply(a: dict, b: dict) -> dict:
    _assert_compatible_flow(a, b)
    left, right = _numeric_shape(a["type"]["scalar"]), _numeric_shape(b["type"]["scalar"])
    complex_product = a["type"]["complexity"] == "complex" and b["type"]["complexity"] == "complex"
    product_signed = left["signed"] or right["signed"]
    signed = complex_product or product_signed
    fraction = left["fraction"] + right["fraction"]
    width = left["width"] + right["width"]
    if complex_product:
        width += 1 if product_signed else 2
    fixed = left["fixed"] or right["fixed"] or fraction != 0
    scalar = ({"kind": "fixed", "signed": signed, "width": width, "fractionWidth": fraction}
              if fixed else {"kind": "integer", "signed": signed, "width": width})
    return _result(a, b, scalar)


def infer_binary_arithmetic(operation: str, a: dict, b: dict) -> dict:
    if operation == "add":
        return infer_add(a, b)
    if operation == "multiply":
        return infer_multiply(a, b)
    raise ValueError(f"Unsupported binary arithmetic operation: {operation!r}")
