"""Exact raw-integer fixed-point rescaling and overflow behavior."""


def _binary_format(scalar: dict) -> dict:
    if scalar.get("kind") == "integer":
        return {"signed": scalar["signed"], "width": scalar["width"], "fraction": 0}
    if scalar.get("kind") == "fixed":
        return {"signed": scalar["signed"], "width": scalar["width"], "fraction": scalar["fractionWidth"]}
    raise ValueError(f"Quantization does not support scalar kind {scalar.get('kind')}")


def _divide_rounded(value: int, divisor: int, mode: str) -> int:
    magnitude_quotient, magnitude_remainder = divmod(abs(value), divisor)
    quotient = -magnitude_quotient if value < 0 else magnitude_quotient
    if magnitude_remainder == 0:
        return quotient
    if mode == "toward_zero":
        return quotient
    if mode == "floor":
        return quotient - 1 if value < 0 else quotient
    if mode == "half_up":
        # Round to nearest; ties go toward positive infinity (UHD ``round.v`` nearest).
        return (value + divisor // 2) // divisor
    if mode != "nearest_even":
        raise ValueError(f"Unsupported rounding mode: {mode!r}")

    comparison = magnitude_remainder * 2 - divisor
    if comparison < 0:
        return quotient
    away_from_zero = quotient - 1 if value < 0 else quotient + 1
    if comparison > 0:
        return away_from_zero
    return quotient if quotient % 2 == 0 else away_from_zero


def quantize_raw(raw_input: int, input_scalar: dict, output_scalar: dict,
                 rounding: str, overflow: str) -> dict:
    if rounding not in {"floor", "toward_zero", "half_up", "nearest_even"}:
        raise ValueError(f"Unsupported rounding mode: {rounding!r}")
    if overflow not in {"wrap", "saturate"}:
        raise ValueError(f"Unsupported overflow mode: {overflow!r}")
    input_format = _binary_format(input_scalar)
    output_format = _binary_format(output_scalar)
    fraction_delta = output_format["fraction"] - input_format["fraction"]
    if fraction_delta >= 0:
        rescaled = raw_input << fraction_delta
    else:
        rescaled = _divide_rounded(raw_input, 1 << -fraction_delta, rounding)

    modulus = 1 << output_format["width"]
    minimum = -(1 << (output_format["width"] - 1)) if output_format["signed"] else 0
    maximum = (1 << (output_format["width"] - 1)) - 1 if output_format["signed"] else modulus - 1
    overflowed = rescaled < minimum or rescaled > maximum
    if not overflowed:
        return {"raw": rescaled, "overflowed": False}
    if overflow == "saturate":
        return {"raw": min(max(rescaled, minimum), maximum), "overflowed": True}
    if overflow != "wrap":
        raise ValueError(f"Unsupported overflow mode: {overflow!r}")

    unsigned_wrapped = rescaled % modulus
    raw = unsigned_wrapped - modulus if output_format["signed"] and unsigned_wrapped > maximum else unsigned_wrapped
    return {"raw": raw, "overflowed": True}
