"""Reject declared formats that would silently change a block's result.

Lowering assigns each result to its declared output. A narrower output drops high bits, and a different
fraction width moves the binary point. The model and the exported Verilog then agree on the same wrong
value, so co-simulation cannot find either mistake.

``type_inference.py`` decides which formats a block accepts. This module turns a disagreement into a message
that names the format to use. It also checks port counts, and that constants and initial values fit the format
that stores them.
"""

from __future__ import annotations

from flow_compiler.type_inference import (BITS, EXACT, HOLDS, TypeInferenceError, accepts, infer_outputs, same_flow)

PORT_COUNTS = {
    "binary_add": (2, 1), "binary_subtract": (2, 1), "binary_multiply": (2, 1), "negate": (1, 1), "absolute": (1, 1),
    "integer_gain": (1, 1), "accumulate": (1, 1), "preserve": (1, 1), "fir_declared_output": (1, 1),
    "bitwise_unary": (1, 1), "bitwise_binary": (2, 1), "bit_slice": (1, 1), "compare": (2, 1), "demux": (1, 2),
    "explicit_quantize": (1, 2), "nco": (1, 2), "sink": (1, 0), "realImagToComplex": (2, 1), "complexToRealImag": (1, 2),
}
ARITHMETIC = {"binary_add", "binary_subtract", "binary_multiply"}
ROUTING = {"realImagToComplex", "complexToRealImag", "lanePack", "laneUnpack"}
MEMORY = {"ram", "trueDualRAM"}  # The memory contract checks these with their addresses and controls.
SHIFT_KINDS = {"bitShiftLeft", "bitShiftRight"}
MAXIMUM_SHIFT_BITS = 16


def _scalar(signal: dict) -> dict:
    scalar = signal["type"]["scalar"]
    return {"signed": scalar["signed"], "width": scalar["width"], "fraction": scalar.get("fractionWidth", 0)}


def describe(signal: dict) -> str:
    fmt = _scalar(signal)
    text = f"{'signed' if fmt['signed'] else 'unsigned'} {fmt['width']}-bit"
    return text + (f" with {fmt['fraction']} fraction bits" if fmt["fraction"] else "")


def _expected_port_counts(kind: str, rule: str, values: dict) -> tuple[int, int] | None:
    count = values.get("count" if rule in ROUTING else "numInputs")
    if kind == "mux2":
        return 2, 1
    if kind in {"constant", "ground"}:
        return 0, 1
    if rule in {"mux", "concatenate", "lanePack"}:
        return (count, 1) if type(count) is int else None
    if rule == "laneUnpack":
        return (1, count) if type(count) is int else None
    return PORT_COUNTS.get(rule)


def _shift_amount_error(name: str, port: dict) -> tuple | None:
    signal = port["signal"]
    if (signal["type"]["scalar"]["kind"] not in {"integer", "fixed"} or _scalar(signal)["signed"]
            or _scalar(signal)["fraction"] or _scalar(signal)["width"] > MAXIMUM_SHIFT_BITS
            or signal["type"]["complexity"] != "real" or signal["timing"]["samplesPerCycle"] != 1):
        return ("E_BLOCK_CONTROL_SIGNAL", f"{name} input 'amount' must be a real unsigned integer of at most "
                f"{MAXIMUM_SHIFT_BITS} bits at one sample per cycle", "amount")
    return None


def type_errors(kind: str, contract: dict, values: dict, inputs: list, outputs: list,
                factors: tuple[int, ...] = ()) -> list[tuple]:
    """Return ``(code, message, port_id)`` for each error.

    ``inputs`` excludes control ports. ``factors`` are the constants that multiply the input.
    """
    rule, name = contract["inferenceRule"], contract["displayName"]
    if kind in SHIFT_KINDS:
        amount = next((port for port in inputs if port["id"] == "amount"), None)
        inputs = [port for port in inputs if port is not amount]
        error = amount and _shift_amount_error(name, amount)
        if error:
            return [error]
    counts = _expected_port_counts(kind, rule, values)
    if counts and counts != (len(inputs), len(outputs)):
        code = "E_ARITHMETIC_PORT_COUNT" if rule in ARITHMETIC else \
            "E_SIGNAL_ROUTING_CONTRACT" if rule in ROUTING else "E_BLOCK_PORT_COUNT"
        return [(code, f"{name} requires {counts[0]} data input(s) and {counts[1]} output(s); "
                 f"received {len(inputs)} and {len(outputs)}", None)]
    if any(port["signal"]["type"]["scalar"]["kind"] not in {"integer", "fixed"} for port in inputs + outputs):
        return []  # The signal profile reports unsupported scalar kinds.
    if rule in MEMORY or rule == "nco" and type(values.get("output_width")) is not int \
            or rule == "bit_slice" and not all(type(values.get(key)) is int for key in ("lo", "hi")):
        return []  # The parameter check reports the wrong type.
    return [*_stored_value_errors(kind, rule, name, values, inputs, outputs),
            *_format_errors(rule, name, values, inputs, outputs, factors)]


def _stored_value_errors(kind: str, rule: str, name: str, values: dict, inputs: list, outputs: list) -> list[tuple]:
    if kind == "constant":
        parameter, port, target = "value", outputs[0], "its output"
    elif kind == "delay" and values.get("delay") != 0 or rule == "accumulate":
        parameter, port, target = "initialValue", outputs[0], "its output"
    elif rule == "fir_declared_output":
        parameter, port, target = "initialValue", inputs[0], "its input"
    else:
        return []
    value, fmt = values.get(parameter), _scalar(port["signal"])
    low, high = (-(1 << fmt["width"] - 1), (1 << fmt["width"] - 1) - 1) if fmt["signed"] else (0, (1 << fmt["width"]) - 1)
    if type(value) is not int or low <= value <= high:
        return []
    return [("E_BLOCK_PARAMETER_RANGE",
             f"{name} parameter '{parameter}' is {value}, but {target} is {describe(port['signal'])} and holds "
             f"{low} to {high}. Change the value or the format", None)]


def _format_errors(rule: str, name: str, values: dict, inputs: list, outputs: list, factors: tuple) -> list[tuple]:
    try:
        inferred = infer_outputs(rule, values, [port["signal"] for port in inputs],
                                 [port["signal"] for port in outputs], factors)
    except TypeInferenceError as error:
        code = "E_ARITHMETIC_INPUT_INCOMPATIBLE" if rule in ARITHMETIC else \
            "E_SIGNAL_ROUTING_CONTRACT" if rule in ROUTING else "E_BLOCK_SIGNAL_RELATION"
        return [(code, f"{name}: {error}", None)]
    errors = []
    for port, output in zip(outputs, inferred or []):
        signal, port_id = port["signal"], port["id"]
        if not same_flow(output, signal):
            lanes = output.signal["timing"]["samplesPerCycle"]
            errors.append(("E_SIGNAL_ROUTING_CONTRACT" if rule in ROUTING else
                           "E_ARITHMETIC_OUTPUT_TYPE" if rule in ARITHMETIC else "E_BLOCK_SIGNAL_RELATION",
                f"{name} output '{port_id}' must be {output.signal['type']['complexity']} with "
                f"{lanes} lane{'s' if lanes > 1 else ''}, like its input", port_id))
        elif not accepts(output, signal):
            errors.append(_format_error(rule, name, port, output, inputs))
    return errors


def _format_error(rule: str, name: str, port: dict, output, inputs: list) -> tuple:
    signal, port_id, needed = port["signal"], port["id"], describe(output.signal)
    if output.freedom == EXACT:
        code = "E_ARITHMETIC_OUTPUT_TYPE" if rule in ARITHMETIC else \
            "E_SIGNAL_ROUTING_CONTRACT" if rule in ROUTING else "E_BLOCK_SIGNAL_RELATION"
        return code, (f"{name} output '{port_id}' is {describe(signal)}, but the result is exactly {needed}. "
                      "Use that output format, then add a Quantize block to change it"), port_id
    if output.freedom == BITS:
        advice = "Match the output width to Hi - Lo + 1" if rule == "bit_slice" else \
            "Widen the output, then add a Bit Slice block if you need fewer bits"
        return "E_BLOCK_OUTPUT_FORMAT", (f"{name} output '{port_id}' has {_scalar(signal)['width']} bits, but the result "
                                         f"has {_scalar(output.signal)['width']}. {advice}"), port_id
    if output.freedom == HOLDS:
        advice = "Match the formats or add a Quantize block before the input" if rule in {"mux", "demux"} else \
            "Use that output format, then add a Quantize block if you need fewer bits"
        return "E_BLOCK_OUTPUT_FORMAT", (f"{name} output '{port_id}' is {describe(signal)}, but the result needs "
                                         f"{needed}. {advice}"), port_id
    fraction = _scalar(inputs[0]["signal"])["fraction"]
    if _scalar(signal)["fraction"] != fraction:
        return "E_BLOCK_OUTPUT_FORMAT", (f"{name} output '{port_id}' has {_scalar(signal)['fraction']} fraction bits, but "
                                         f"its input has {fraction}. Match them, then add a Quantize block to change the "
                                         "binary point"), port_id
    return "E_BLOCK_OUTPUT_FORMAT", (f"{name} output '{port_id}' is unsigned, but the result can be negative. "
                                     "Use a signed output"), port_id
