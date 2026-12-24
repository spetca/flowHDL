"""The type rules: what each block's inputs and parameters say about its outputs.

``infer_outputs`` is the only place that knows them. Validation compares a design's declared formats with
its answer (``type_checks.py``), and the editor's ``TypeInference.ts`` states the same rules to update a
graph while it is drawn. ``scripts/test_type_rules.py`` compares both on many random formats.
"""
from __future__ import annotations

from dataclasses import dataclass

# How far a designer may choose an output format other than the inferred one. Lanes and complexity always follow.
EXACT = "exact"        # The same format.
SIGNED = "signed"      # The same format, or the signed one of the same width.
HOLDS = "holds"        # Any format that holds every value of the inferred one unchanged.
BITS = "bits"          # Any format with at least as many bits, because the result is a bit pattern.
SCALE = "scale"        # Any width, which wraps as documented. The binary point is fixed, and the sign if needed.
DECLARED = "declared"  # The block converts to whatever format is declared.


@dataclass(frozen=True)
class OutputType:
    signal: dict
    freedom: str


class TypeInferenceError(ValueError):
    """The inputs cannot be combined by this block."""


def _numeric(scalar: dict) -> dict:
    if scalar["kind"] == "integer":
        return {"signed": scalar["signed"], "width": scalar["width"], "fraction": 0, "fixed": False}
    if scalar["kind"] == "fixed":
        return {"signed": scalar["signed"], "width": scalar["width"], "fraction": scalar["fractionWidth"], "fixed": True}
    raise TypeInferenceError("Floating-point inference is not supported yet" if scalar["kind"] == "float"
                             else f"Unsupported scalar kind: {scalar['kind']!r}")


def _signal(like: dict, *, signed: bool, width: int, fraction: int = 0, fixed: bool = False,
            complexity: str | None = None, lanes: int | None = None) -> dict:
    scalar = {"kind": "fixed", "signed": signed, "width": width, "fractionWidth": fraction} if fixed or fraction \
        else {"kind": "integer", "signed": signed, "width": width}
    return {"type": {"scalar": scalar, "complexity": complexity or like["type"]["complexity"],
                     "shape": list(like["type"]["shape"])},
            "timing": {**like["timing"], "samplesPerCycle": lanes or like["timing"]["samplesPerCycle"]}}


def _same_lanes(inputs: list[dict]) -> None:
    for signal in inputs[1:]:
        if signal["type"]["shape"] != inputs[0]["type"]["shape"]:
            raise TypeInferenceError(f"Signal shape mismatch: {inputs[0]['type']['shape']} != {signal['type']['shape']}")
        if signal["timing"]["samplesPerCycle"] != inputs[0]["timing"]["samplesPerCycle"]:
            raise TypeInferenceError(f"Samples-per-cycle mismatch: {inputs[0]['timing']['samplesPerCycle']} != "
                                     f"{signal['timing']['samplesPerCycle']}")


def _same_flow(inputs: list[dict]) -> None:
    _same_lanes(inputs)
    if any(signal["type"]["complexity"] != inputs[0]["type"]["complexity"] for signal in inputs):
        raise TypeInferenceError("Real and complex inputs cannot be mixed")


def _same_format(inputs: list[dict]) -> None:
    if any(signal["type"] != inputs[0]["type"] for signal in inputs):
        raise TypeInferenceError("All inputs need the same component format and complexity")


def _common_format(formats: list[dict]) -> dict:
    """The smallest format that holds every value of each format, without rescaling any of them."""
    signed = any(item["signed"] for item in formats)
    if len({item["fraction"] for item in formats}) > 1:
        raise TypeInferenceError("The inputs have different fraction bits. Add a Quantize block to align their binary points")
    return {"signed": signed, "width": max(item["width"] + int(signed and not item["signed"]) for item in formats),
            "fraction": formats[0]["fraction"], "fixed": any(item["fixed"] for item in formats)}


def infer_add(a: dict, b: dict) -> dict:
    _same_lanes([a, b])
    left, right = _numeric(a["type"]["scalar"]), _numeric(b["type"]["scalar"])
    signed = left["signed"] or right["signed"]
    fraction = max(left["fraction"], right["fraction"])
    integer_bits = max(item["width"] - item["fraction"] + int(signed and not item["signed"]) for item in (left, right))
    return _signal(a, signed=signed, width=fraction + integer_bits + 1, fraction=fraction,
                   fixed=left["fixed"] or right["fixed"], complexity=_either_complex(a, b))


def infer_multiply(a: dict, b: dict) -> dict:
    _same_lanes([a, b])
    left, right = _numeric(a["type"]["scalar"]), _numeric(b["type"]["scalar"])
    complex_product = a["type"]["complexity"] == "complex" and b["type"]["complexity"] == "complex"
    signed = left["signed"] or right["signed"]
    # A complex product adds or subtracts two products. Unsigned ones also need a sign bit.
    growth = (1 if signed else 2) if complex_product else 0
    return _signal(a, signed=complex_product or signed, width=left["width"] + right["width"] + growth,
                   fraction=left["fraction"] + right["fraction"], fixed=left["fixed"] or right["fixed"],
                   complexity=_either_complex(a, b))


def _either_complex(a: dict, b: dict) -> str:
    return "complex" if "complex" in (a["type"]["complexity"], b["type"]["complexity"]) else "real"


def infer_outputs(rule: str, values: dict, inputs: list[dict], declared: list[dict],
                  factors: tuple[int, ...] = ()) -> list[OutputType] | None:
    """Return one type per output, or None if the designer alone decides them.

    ``inputs`` are the data inputs' descriptors in port order, without controls. ``declared`` are the current
    outputs, which decide what the rule leaves free. ``factors`` are the constants that multiply the input.
    """
    if rule == "nco":
        width = values["output_width"]
        return [OutputType(_signal(signal, signed=True, width=width, complexity="real", lanes=1), HOLDS)
                for signal in declared]
    if not inputs or rule in {"boundary_source", "boundary_sink", "declared_output", "declared_ports", "rom", "sink",
                              "subsystem_boundary", "unsupported"}:
        return None

    first = inputs[0]
    if rule == "binary_add":
        return [OutputType(infer_add(*inputs), EXACT)]
    if rule == "binary_subtract":
        # A difference of unsigned values wraps if it is negative. The same number of bits, read as signed, holds all of them.
        return [OutputType(infer_add(*inputs), SIGNED)]
    if rule == "binary_multiply":
        return [OutputType(infer_multiply(*inputs), EXACT)]
    if rule == "preserve":
        return [OutputType(first, EXACT)]
    if rule in {"ram", "trueDualRAM"}:
        stored = OutputType(inputs[1], EXACT)
        if rule == "ram":
            return [stored] * len(declared)
        return [stored, stored, OutputType(_signal(inputs[1], signed=False, width=1, complexity="real"), EXACT)]

    if rule in {"realImagToComplex", "lanePack"}:
        _same_format(inputs)
        if rule == "lanePack":
            return [OutputType(_with(first, lanes=sum(item["timing"]["samplesPerCycle"] for item in inputs)), EXACT)]
        _same_lanes(inputs)
        if first["type"]["complexity"] != "real":
            raise TypeInferenceError("The real and imaginary parts must be real signals")
        return [OutputType(_with(first, complexity="complex"), EXACT)]
    if rule == "complexToRealImag":
        if first["type"]["complexity"] != "complex":
            raise TypeInferenceError("The input must be a complex signal")
        return [OutputType(_with(first, complexity="real"), EXACT)] * 2
    if rule == "laneUnpack":
        lanes, remainder = divmod(first["timing"]["samplesPerCycle"], len(declared))
        if remainder:
            raise TypeInferenceError(f"{first['timing']['samplesPerCycle']} lanes cannot be split into "
                                     f"{len(declared)} equal groups")
        return [OutputType(_with(first, lanes=lanes), EXACT)] * len(declared)

    _same_flow(inputs)
    formats = [_numeric(signal["type"]["scalar"]) for signal in inputs]
    source = formats[0]
    if rule == "absolute":
        extra = int(first["type"]["complexity"] == "complex" and not source["signed"])
        return [OutputType(_signal(first, **{**source, "signed": False, "width": source["width"] + extra},
                                   complexity="real"), EXACT)]
    if rule == "negate":
        return [OutputType(_signal(first, **{**source, "signed": True, "width": source["width"] + 1}), HOLDS)]
    if rule in {"mux", "demux"}:
        return [OutputType(_signal(first, **_common_format(formats)), HOLDS)] * len(declared)
    if rule in {"bitwise_unary", "bitwise_binary"}:
        same_scale = len({item["fraction"] for item in formats}) == 1
        return [OutputType(_signal(first, signed=any(item["signed"] for item in formats),
                                   width=max(item["width"] for item in formats),
                                   fraction=source["fraction"] if same_scale else 0,
                                   fixed=same_scale and any(item["fixed"] for item in formats)), BITS)]
    if rule == "concatenate":
        return [OutputType(_signal(first, signed=False, width=sum(item["width"] for item in formats)), BITS)]
    if rule == "bit_slice":
        return [OutputType(_signal(first, signed=False, width=values["hi"] - values["lo"] + 1), BITS)]
    if rule == "compare":
        return [OutputType(_signal(first, signed=False, width=1), HOLDS)]
    if rule in {"integer_gain", "accumulate", "fir_declared_output"}:
        current = _numeric(declared[0]["type"]["scalar"])
        negative = any(factor < 0 or factor and source["signed"] for factor in factors)
        return [OutputType(_signal(first, **{**source, "signed": current["signed"] or negative,
                                             "width": source["width"] if rule == "integer_gain" else current["width"]}),
                           SCALE)]
    if rule == "explicit_quantize":
        return [OutputType(_with(first, scalar=declared[0]["type"]["scalar"]), DECLARED),
                OutputType(_signal(first, signed=False, width=1, complexity="real"), HOLDS)]
    raise TypeInferenceError(f"Unsupported inference rule: {rule!r}")


def _with(signal: dict, *, scalar: dict | None = None, complexity: str | None = None, lanes: int | None = None) -> dict:
    return {"type": {**signal["type"], "scalar": scalar or signal["type"]["scalar"],
                     "complexity": complexity or signal["type"]["complexity"]},
            "timing": {**signal["timing"], "samplesPerCycle": lanes or signal["timing"]["samplesPerCycle"]}}


def _same_scalar(a: dict, b: dict) -> bool:
    """An integer and a fixed-point number without fraction bits are the same format."""
    left, right = _numeric(a), _numeric(b)
    return all(left[key] == right[key] for key in ("signed", "width", "fraction"))


def accepts(output: OutputType, declared: dict) -> bool:
    """Whether a declared scalar format is within the freedom that the block allows."""
    needed, target = _numeric(output.signal["type"]["scalar"]), _numeric(declared["type"]["scalar"])
    if output.freedom == EXACT:
        return _same_scalar(output.signal["type"]["scalar"], declared["type"]["scalar"])
    if output.freedom == SIGNED:
        return (target["width"], target["fraction"]) == (needed["width"], needed["fraction"]) and target["signed"] >= needed["signed"]
    if output.freedom == HOLDS:
        # A signed format spends one bit on the sign, which an unsigned value then lacks.
        return (target["fraction"] == needed["fraction"] and (target["signed"] or not needed["signed"])
                and target["width"] >= needed["width"] + int(target["signed"] and not needed["signed"]))
    if output.freedom == BITS:
        return target["width"] >= needed["width"]
    if output.freedom == SCALE:
        return target["fraction"] == needed["fraction"] and (target["signed"] or not needed["signed"])
    return True


def same_flow(output: OutputType, declared: dict) -> bool:
    return (output.signal["type"]["complexity"], output.signal["type"]["shape"], output.signal["timing"]) == \
        (declared["type"]["complexity"], declared["type"]["shape"], declared["timing"])
