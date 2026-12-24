"""Reject declared formats that would silently change a block's result.

Lowering assigns each result to its declared output. A narrower output drops high bits, and a different
fraction width moves the binary point. The model and the exported Verilog then agree on the same wrong
value, so co-simulation cannot find either mistake.

``type_inference.py`` decides which formats a block accepts. This module turns a disagreement into a message
that names the format to use. It also checks port counts, and that constants and initial values fit the format
that stores them.
"""

from __future__ import annotations

from flow_compiler.signals import fmt, port_format, signal_format
from flow_compiler.type_inference import (BITS, EXACT, HOLDS, SIGNED, TypeInferenceError, accepts, infer_outputs, same_flow)

ARITHMETIC = {"binary_add", "binary_subtract", "binary_multiply"}
ROUTING = {"realImagToComplex", "complexToRealImag", "lanePack", "laneUnpack"}


def describe(signal: dict) -> str:
    form = signal_format(signal)
    text = f"{'signed' if form.signed else 'unsigned'} {form.width}-bit"
    return text + (f" with {form.fraction} fraction bits" if form.fraction else "")


def _expected_count(stated: int | dict, values: dict) -> int | None:
    """The catalog states a number of ports, or the parameter that holds it."""
    count = values.get(stated["parameter"]) if isinstance(stated, dict) else stated
    return count if type(count) is int else None


def _optional_input_error(name: str, port: dict, maximum: int) -> tuple | None:
    form = port_format(port)
    if form != fmt(form.width, signed=False)._replace(kind=form.kind) or form.kind == "float" or form.width > maximum:
        return ("E_BLOCK_CONTROL_SIGNAL", f"{name} input '{port['id']}' must be a real unsigned integer of at most "
                f"{maximum} bits at one sample per cycle", port["id"])
    return None


def type_errors(contract: dict, values: dict, inputs: list, outputs: list,
                factors: tuple[int, ...] = ()) -> list[tuple]:
    """Return ``(code, message, port_id)`` for each error.

    ``inputs`` excludes control ports. ``factors`` are the constants that multiply the input.
    """
    rule, name, interface = contract["inferenceRule"], contract["displayName"], contract["interface"]
    optional = interface.get("optionalInputs", {})
    for port in inputs:
        error = port["id"] in optional and _optional_input_error(name, port, optional[port["id"]]["maximumWidth"])
        if error:
            return [error]
    inputs = [port for port in inputs if port["id"] not in optional]
    if "dataInputs" in interface:
        counts = [_expected_count(interface[side], values) for side in ("dataInputs", "dataOutputs")]
        if None not in counts and counts != [len(inputs), len(outputs)]:
            code = "E_ARITHMETIC_PORT_COUNT" if rule in ARITHMETIC else \
                "E_SIGNAL_ROUTING_CONTRACT" if rule in ROUTING else "E_BLOCK_PORT_COUNT"
            return [(code, f"{name} requires {counts[0]} data input(s) and {counts[1]} output(s); "
                     f"received {len(inputs)} and {len(outputs)}", None)]
    if any(port_format(port).kind == "float" for port in inputs + outputs):
        return []  # The signal profile reports unsupported scalar kinds.
    if "memory" in contract or rule == "nco" and type(values.get("output_width")) is not int \
            or rule == "bit_slice" and not all(type(values.get(key)) is int for key in ("lo", "hi")):
        return []  # The memory check compares these with their addresses. The parameter check reports a wrong type.
    return [*_stored_value_errors(contract, values, inputs, outputs),
            *_format_errors(rule, name, values, inputs, outputs, factors)]


def _stored_value_errors(contract: dict, values: dict, inputs: list, outputs: list) -> list[tuple]:
    """The catalog says which port's format has to hold the value of a parameter."""
    latency = contract["timing"]["latency"]
    if latency["kind"] == "parameter" and values.get(latency["parameter"]) == 0:
        return []  # Without a register, nothing stores the initial value.
    errors = []
    for parameter, spec in contract["parameters"].items():
        if "fits" not in spec:
            continue
        port = (outputs if spec["fits"] == "output" else inputs)[0]
        value, form = values.get(parameter), port_format(port)
        low, high = (-(1 << form.width - 1), (1 << form.width - 1) - 1) if form.signed else (0, (1 << form.width) - 1)
        if type(value) is int and not low <= value <= high:
            errors.append(("E_BLOCK_PARAMETER_RANGE",
                f"{contract['displayName']} parameter '{parameter}' is {value}, but its {spec['fits']} is "
                f"{describe(port['signal'])} and holds {low} to {high}. Change the value or the format", None))
    return errors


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
    if output.freedom in (EXACT, SIGNED):
        code = "E_ARITHMETIC_OUTPUT_TYPE" if rule in ARITHMETIC else \
            "E_SIGNAL_ROUTING_CONTRACT" if rule in ROUTING else "E_BLOCK_SIGNAL_RELATION"
        return code, (f"{name} output '{port_id}' is {describe(signal)}, but the result is exactly {needed}. "
                      "Use that output format, then add a Quantize block to change it"
                      + (". The signed format of that width also works, and keeps negative results"
                         if output.freedom == SIGNED and not signal_format(output.signal).signed else "")), port_id
    if output.freedom == BITS:
        advice = "Match the output width to Hi - Lo + 1" if rule == "bit_slice" else \
            "Widen the output, then add a Bit Slice block if you need fewer bits"
        return "E_BLOCK_OUTPUT_FORMAT", (f"{name} output '{port_id}' has {signal_format(signal).width} bits, but the result "
                                         f"has {signal_format(output.signal).width}. {advice}"), port_id
    if output.freedom == HOLDS:
        advice = "Match the formats or add a Quantize block before the input" if rule in {"mux", "demux"} else \
            "Use that output format, then add a Quantize block if you need fewer bits"
        return "E_BLOCK_OUTPUT_FORMAT", (f"{name} output '{port_id}' is {describe(signal)}, but the result needs "
                                         f"{needed}. {advice}"), port_id
    fraction = port_format(inputs[0]).fraction
    if signal_format(signal).fraction != fraction:
        return "E_BLOCK_OUTPUT_FORMAT", (f"{name} output '{port_id}' has {signal_format(signal).fraction} fraction bits, but "
                                         f"its input has {fraction}. Match them, then add a Quantize block to change the "
                                         "binary point"), port_id
    return "E_BLOCK_OUTPUT_FORMAT", (f"{name} output '{port_id}' is unsigned, but the result can be negative. "
                                     "Use a signed output"), port_id
