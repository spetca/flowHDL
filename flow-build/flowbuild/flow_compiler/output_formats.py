"""Reject declared output formats that would silently change a block's result.

Lowering assigns each result to its declared output. A narrower output drops high bits, and a different
fraction width moves the binary point. The model and the exported Verilog then agree on the same wrong
value, so co-simulation cannot find either mistake.

Wider outputs are allowed because they hold the same value. Gain and accumulator widths are left to the
designer, whose documented contract is to wrap, but their sign and binary point must follow the input. Bit operations
work on bit patterns, so only lost bits are errors. Adders, multipliers and the ``preserve`` blocks have
exact rules elsewhere. Constants and initial values must fit the format that stores them.
"""

from __future__ import annotations

FLAG = {"signed": False, "width": 1, "fraction": 0}
FIXED_PORT_COUNTS = {"negate": (1, 1), "integer_gain": (1, 1), "accumulate": (1, 1), "bitwise_unary": (1, 1),
                     "bitwise_binary": (2, 1), "bit_slice": (1, 1), "demux": (1, 2),
                     "preserve": (1, 1), "fir_declared_output": (1, 1), "nco": (1, 2), "sink": (1, 0)}
SHIFT_KINDS = {"bitShiftLeft", "bitShiftRight"}
MAXIMUM_SHIFT_BITS = 16


def _format(port: dict) -> dict | None:
    scalar = port["signal"]["type"]["scalar"]
    if scalar["kind"] not in {"integer", "fixed"}:
        return None
    return {"signed": scalar["signed"], "width": scalar["width"], "fraction": scalar.get("fractionWidth", 0)}


def _describe(fmt: dict) -> str:
    text = f"{'signed' if fmt['signed'] else 'unsigned'} {fmt['width']}-bit"
    return text + (f" with {fmt['fraction']} fraction bits" if fmt["fraction"] else "")


def _holds(target: dict, source: dict) -> bool:
    """Whether every value of ``source`` has the same raw integer and meaning in ``target``."""
    if target["fraction"] != source["fraction"] or source["signed"] and not target["signed"]:
        return False
    sign_bit = int(target["signed"] and not source["signed"])
    return target["width"] >= source["width"] + sign_bit


def _expected_port_counts(kind: str, rule: str, values: dict) -> tuple[int, int] | None:
    if kind in {"mux2", "compare"}:
        return 2, 1
    if kind in {"constant", "ground"}:
        return 0, 1
    if rule in {"mux", "concatenate"}:
        count = values.get("numInputs")
        return (count, 1) if type(count) is int else None
    return FIXED_PORT_COUNTS.get(rule)


def output_format_errors(kind: str, contract: dict, values: dict, inputs: list, outputs: list,
                         coefficients: tuple[int, ...] = ()) -> list[tuple]:
    """Return ``(code, message, port_id)`` for each error.

    ``inputs`` excludes control ports. ``coefficients`` are a FIR's quantized integers.
    """
    rule, name = contract["inferenceRule"], contract["displayName"]
    if kind in SHIFT_KINDS:
        amount = next((port for port in inputs if port["id"] == "amount"), None)
        inputs = [port for port in inputs if port is not amount]
        if amount is not None:
            fmt = _format(amount)
            if (fmt is None or fmt["signed"] or fmt["fraction"] or fmt["width"] > MAXIMUM_SHIFT_BITS
                    or amount["signal"]["type"]["complexity"] != "real"
                    or amount["signal"]["timing"]["samplesPerCycle"] != 1):
                return [("E_BLOCK_CONTROL_SIGNAL", f"{name} input 'amount' must be a real unsigned integer of at most "
                         f"{MAXIMUM_SHIFT_BITS} bits at one sample per cycle", "amount")]
    counts = _expected_port_counts(kind, rule, values)
    if counts and counts != (len(inputs), len(outputs)):
        return [("E_BLOCK_PORT_COUNT",
                 f"{name} requires {counts[0]} data input(s) and {counts[1]} output(s); "
                 f"received {len(inputs)} and {len(outputs)}", None)]
    sources, targets = [_format(port) for port in inputs], [_format(port) for port in outputs]
    if None in sources or None in targets:
        return []  # The signal profile reports unsupported scalar kinds.

    errors = []

    def require_value(parameter: str, fmt: dict, target: str) -> None:
        value = values.get(parameter)
        low, high = (-(1 << fmt["width"] - 1), (1 << fmt["width"] - 1) - 1) if fmt["signed"] else (0, (1 << fmt["width"]) - 1)
        if type(value) is int and not low <= value <= high:
            errors.append(("E_BLOCK_PARAMETER_RANGE",
                f"{name} parameter '{parameter}' is {value}, but {target} is {_describe(fmt)} and holds "
                f"{low} to {high}. Change the value or the format", None))

    def require(index: int, needed: dict) -> None:
        if not _holds(targets[index], needed):
            port_id = outputs[index]["id"]
            errors.append(("E_BLOCK_OUTPUT_FORMAT",
                f"{name} output '{port_id}' is {_describe(targets[index])}, but the result needs "
                f"{_describe(needed)}. Use that output format, then add a Quantize block if you need fewer bits",
                port_id))

    def require_bits(width: int, advice="Widen the output, then add a Bit Slice block if you need fewer bits") -> None:
        if targets[0]["width"] < width:
            errors.append(("E_BLOCK_OUTPUT_FORMAT",
                f"{name} output '{outputs[0]['id']}' has {targets[0]['width']} bits, but the result has {width}. "
                + advice, outputs[0]["id"]))

    if kind == "constant":
        require_value("value", targets[0], "its output")
    elif kind == "delay" and values.get("delay") != 0 or rule == "accumulate":
        require_value("initialValue", targets[0], "its output")
    elif rule == "fir_declared_output":
        require_value("initialValue", sources[0], "its input")

    if rule in {"integer_gain", "accumulate", "fir_declared_output"} and not targets[0]["signed"]:
        if rule == "integer_gain":
            gain = values.get("gain")
            factors = [gain] if type(gain) is int else []  # The parameter check reports any other type.
        else:
            factors = coefficients if rule == "fir_declared_output" else [1]
        if any(factor < 0 or factor and sources[0]["signed"] for factor in factors):
            errors.append(("E_BLOCK_OUTPUT_FORMAT",
                f"{name} output '{outputs[0]['id']}' is unsigned, but the result can be negative. Use a signed output",
                outputs[0]["id"]))
    if rule == "negate":
        require(0, {**sources[0], "signed": True, "width": sources[0]["width"] + 1})
    elif rule in {"mux", "demux"}:
        for port, source in zip(inputs, sources):
            for output, target in zip(outputs, targets):
                if not _holds(target, source):
                    errors.append(("E_BLOCK_OUTPUT_FORMAT",
                        f"{name} passes '{port['id']}' ({_describe(source)}) to '{output['id']}' "
                        f"({_describe(target)}), which cannot hold every input value unchanged. "
                        "Match the formats or add a Quantize block before the input", output["id"]))
    elif rule in {"integer_gain", "accumulate"}:
        if targets[0]["fraction"] != sources[0]["fraction"]:
            errors.append(("E_BLOCK_OUTPUT_FORMAT",
                f"{name} output '{outputs[0]['id']}' has {targets[0]['fraction']} fraction bits, but its input has "
                f"{sources[0]['fraction']}. Match them, then add a Quantize block to change the binary point",
                outputs[0]["id"]))
    elif rule in {"bitwise_unary", "bitwise_binary"}:
        require_bits(max(source["width"] for source in sources))
    elif rule == "concatenate":
        require_bits(sum(source["width"] for source in sources))
    elif rule == "bit_slice":
        if type(values.get("lo")) is int and type(values.get("hi")) is int:
            require_bits(values["hi"] - values["lo"] + 1, "Match the output width to Hi - Lo + 1")
    elif rule == "explicit_quantize" and len(outputs) == 2:
        require(1, FLAG)
    elif kind == "compare":
        require(0, FLAG)
    elif rule == "nco" and type(values.get("output_width")) is int:
        for index in range(len(outputs)):
            require(index, {"signed": True, "width": values["output_width"], "fraction": 0})
    return errors
