"""Independent numerical references for every primitive block.

Written from the block reference pages, in plain Python integers and fractions. Nothing here imports the compiler,
so a mistake shared by the simulator and the exported Verilog still disagrees with these models.

A format is a dict with ``width``, ``signed``, ``fraction``, ``complex`` and ``lanes``. A port value is a list with
one tuple per lane, holding (value,) or (real, imaginary) raw integers. ``REFERENCES[kind](params, inputs, outputs)``
returns ``step(values, reset)``, which gives the outputs just after one clock edge.
"""

from fractions import Fraction
from math import floor, isqrt, pi, sin


def wrap(value, shape):
    """Keep the low bits, read in the given format."""
    value %= 1 << shape["width"]
    return value - (1 << shape["width"]) if shape["signed"] and value >> shape["width"] - 1 else value


def limits(shape):
    if shape["signed"]:
        return -(1 << shape["width"] - 1), (1 << shape["width"] - 1) - 1
    return 0, (1 << shape["width"]) - 1


def pattern(value, shape):
    return value % (1 << shape["width"])


def zero(shape, value=0):
    return [(value,) * (2 if shape["complex"] else 1) for _ in range(shape["lanes"])]


def each(function, *ports):
    """Apply a real function to matching components of matching lanes."""
    return [tuple(function(*parts) for parts in zip(*lane)) for lane in zip(*ports)]


def stateless(function):
    def build(params, inputs, outputs):
        def step(values, reset):
            result = function(values, params, inputs, outputs)
            return result if isinstance(result, dict) else {"dout_0": result}
        return step
    return build


def componentwise(function):
    """``function(value, input format, output format, params)`` before wrapping into the output."""
    def apply(values, params, inputs, outputs):
        source, target = inputs["din_0"], outputs["dout_0"]
        return each(lambda value: wrap(function(value, source, target, params), target), values["din_0"])
    return stateless(apply)


# ---- Arithmetic -----------------------------------------------------------------------------------------------

def _pair(lane):
    return lane if len(lane) == 2 else (lane[0], 0)


def _sum(sign):
    def apply(values, params, inputs, outputs):
        a, b, target = inputs["din_0"], inputs["din_1"], outputs["dout_0"]
        up_a, up_b = target["fraction"] - a["fraction"], target["fraction"] - b["fraction"]
        result = []
        for left, right in zip(values["din_0"], values["din_1"]):
            total = [wrap((x << up_a) + sign * (y << up_b), target) for x, y in zip(_pair(left), _pair(right))]
            result.append(tuple(total[:len(zero(target)[0])]))
        return result
    return stateless(apply)


def _product(values, params, inputs, outputs):
    target, result = outputs["dout_0"], []
    for left, right in zip(values["din_0"], values["din_1"]):
        (a, b), (c, d) = _pair(left), _pair(right)
        parts = (a * c - b * d, a * d + b * c)
        result.append(tuple(wrap(part, target) for part in parts[:len(zero(target)[0])]))
    return result


def _magnitude(values, params, inputs, outputs):
    return [(abs(lane[0]) if len(lane) == 1 else isqrt(lane[0] ** 2 + lane[1] ** 2),) for lane in values["din_0"]]


def round_fraction(value, policy):
    low = floor(value)
    rest = value - low
    if policy == "floor":
        return low
    if policy == "toward_zero":
        return low + (value < 0 and rest > 0)
    if policy == "half_up":
        return low + (rest >= Fraction(1, 2))
    return low + (rest > Fraction(1, 2) or rest == Fraction(1, 2) and low % 2)  # nearest_even


def _quantize(values, params, inputs, outputs):
    source, target = inputs["din_0"], outputs["dout_0"]
    low, high = limits(target)
    data, flags = [], []
    for lane in values["din_0"]:
        exact = [round_fraction(Fraction(value) * Fraction(2) ** (target["fraction"] - source["fraction"]),
                                params.get("rounding", "nearest_even")) for value in lane]
        saturate = params.get("overflow", "saturate") == "saturate"
        data.append(tuple(min(high, max(low, value)) if saturate else wrap(value, target) for value in exact))
        flags.append((int(any(not low <= value <= high for value in exact)),))
    return {"dout_0": data, "overflow": flags}


COMPARISONS = {"eq": lambda a, b: a == b, "ne": lambda a, b: a != b, "lt": lambda a, b: a < b,
               "le": lambda a, b: a <= b, "gt": lambda a, b: a > b, "ge": lambda a, b: a >= b}


def _compare(values, params, inputs, outputs):
    scale = [Fraction(1, 1 << inputs[port]["fraction"]) for port in ("din_0", "din_1")]
    test = COMPARISONS[params.get("operation", "eq")]
    return each(lambda a, b: int(test(a * scale[0], b * scale[1])), values["din_0"], values["din_1"])


# ---- Bit operations -------------------------------------------------------------------------------------------

def _shift_left(values, params, inputs, outputs):
    amount = values["amount"][0][0] if "amount" in values else params.get("amount", 1)
    return each(lambda value: wrap(value << amount, outputs["dout_0"]), values["din_0"])


def _shift_right(values, params, inputs, outputs):
    source = inputs["din_0"]
    amount = values["amount"][0][0] if "amount" in values else params.get("amount", 1)
    arithmetic = params.get("arithmetic", False) and source["signed"]
    return each(lambda value: wrap((value if arithmetic else pattern(value, source)) >> amount, source),
                values["din_0"])


def _rotate(value, source, target, params):
    width, bits = source["width"], pattern(value, source)
    left = params.get("amount", 1) * (1 if params.get("direction", "left") == "left" else -1) % width
    return bits << left | bits >> width - left


def _concat(values, params, inputs, outputs):
    result = []
    for lane in range(outputs["dout_0"]["lanes"]):
        bits = 0
        for index in range(params.get("numInputs", 2)):
            shape = inputs[f"din_{index}"]
            bits = bits << shape["width"] | pattern(values[f"din_{index}"][lane][0], shape)
        result.append((wrap(bits, outputs["dout_0"]),))
    return result


def _bitwise(function):
    return stateless(lambda values, params, inputs, outputs: each(
        lambda a, b: wrap(function(a, b), outputs["dout_0"]), values["din_0"], values["din_1"]))


# ---- Selection and routing ------------------------------------------------------------------------------------

def _indexed_mux(values, params, inputs, outputs):
    index = values["sel"][0][0]
    return values[f"din_{index}"] if index < params.get("numInputs", 4) else zero(outputs["dout_0"])


def _demux(values, params, inputs, outputs):
    select = values["sel"][0][0]
    return {f"dout_{index}": values["din_0"] if select == index else zero(outputs[f"dout_{index}"])
            for index in range(2)}


def _lane_unpack(values, params, inputs, outputs):
    size = outputs["dout_0"]["lanes"]
    return {f"dout_{index}": values["din_0"][index * size:(index + 1) * size] for index in range(len(outputs))}


# ---- Registers ------------------------------------------------------------------------------------------------

def _gates(values, params, reset):
    """Return (clear, advance). Reset has priority over enable."""
    clear = reset or params.get("useLocalReset", False) and values["reset"][0][0] == 1
    return clear, not params.get("useClockEnable", False) or values["enable"][0][0] == 1


def delay(params, inputs, outputs):
    initial = zero(outputs["dout_0"], params.get("initialValue", 0))
    line = [initial] * params.get("delay", 1)

    def step(values, reset):
        clear, advance = _gates(values, params, reset)
        if not line:
            return {"dout_0": values["din_0"]}
        if clear:
            line[:] = [initial] * len(line)
        elif advance:
            line[:] = [values["din_0"], *line[:-1]]
        return {"dout_0": line[-1]}
    return step


def accumulator(params, inputs, outputs):
    target = outputs["dout_0"]
    initial = zero(target, params.get("initialValue", 0))
    total = initial

    def step(values, reset):
        nonlocal total
        clear, advance = _gates(values, params, reset)
        if clear:
            total = initial
        elif advance:
            total = each(lambda a, b: wrap(a + b, target), total, values["din_0"])
        return {"dout_0": total}
    return step


def fir(params, inputs, outputs):
    """Integer coefficients, or decimal ones quantized to the nearest even step when a fraction width is given."""
    fraction = params.get("coefficientFractionBits", 0)
    taps = [round_fraction(Fraction(text.strip()) * (1 << fraction), "nearest_even")
            for text in params.get("coefficients", "1,2,3").split(",")]
    initial = zero(inputs["din_0"], params.get("initialValue", 0))
    history, result = [initial] * (len(taps) - 1), zero(outputs["dout_0"])

    def step(values, reset):
        nonlocal history, result
        clear, advance = _gates(values, params, reset)
        if clear:
            history, result = [initial] * (len(taps) - 1), zero(outputs["dout_0"])
        elif advance:
            samples = [values["din_0"], *history]
            result = each(lambda *parts: wrap(floor(Fraction(sum(c * x for c, x in zip(taps, parts)), 1 << fraction)),
                                              outputs["dout_0"]), *samples)
            history = samples[:-1]
        return {"dout_0": result}
    return step


def nco(params, inputs, outputs):
    """Each table entry covers one phase step and holds the value at the middle of that step."""
    width, table = params.get("accum_width", 32), params.get("lut_size", 10)
    amplitude = (1 << params.get("output_width", 16) - 1) - 1
    drop = width - table - params.get("phase_trunc", 0)
    phase = 0

    def step(values, reset):
        nonlocal phase
        phase = 0 if reset else (phase + values["phase_inc"][0][0]) % (1 << width)
        index = (phase >> drop) % (1 << table)
        angle = 2 * pi * (index + 0.5) / (1 << table)
        return {"sin": [(round(amplitude * sin(angle)),)], "cos": [(round(amplitude * sin(angle + pi / 2)),)]}
    return step


# ---- Memories -------------------------------------------------------------------------------------------------

def _image(params, shape):
    words = [int(word) for word in params.get("words", "0,0,0,0").split(",")]
    words += [0] * (params.get("depth", 0) - len(words))
    if not shape["complex"]:
        return [[(word,)] for word in words]
    # Complex words hold the real part in the high half.
    half = shape["width"]
    return [[(wrap(word >> half, shape), wrap(word, shape))] for word in words]


def rom(params, inputs, outputs):
    words, shape = _image({"words": "0,1,2,3", **params}, outputs["dout_0"]), outputs["dout_0"]
    held = zero(shape)

    def step(values, reset):
        nonlocal held
        clear, advance = _gates(values, params, reset)
        if clear:
            held = zero(shape)
        elif advance:
            address = values["din_0"][0][0]
            held = words[address] if address < len(words) else zero(shape)
        return {"dout_0": held}
    return step


def _memory(writers, readers, flag=None):
    """``writers`` lists (address, data, enable) ports. ``readers`` lists (address port, output, mode parameter)."""
    def build(params, inputs, outputs):
        shape = outputs["dout_0"]
        words = _image(params, shape)
        held = {output: zero(shape) for _, output, _ in readers}

        def step(values, reset):
            scalar = lambda port: values[port][0][0]
            if reset:
                held.update({output: zero(outputs[output]) for output in outputs})
                return dict(held)
            writes = [(scalar(address), values[data]) for address, data, enable in writers
                      if scalar(enable) and scalar(address) < len(words)]
            conflict = len(writes) == 2 and writes[0][0] == writes[1][0]
            if flag:
                held[flag] = [(int(conflict),)]
            if conflict:
                return dict(held)  # A forbidden double write changes neither the words nor the outputs.
            written = dict(writes)
            for port, output, parameter in readers:
                address, mode = scalar(port), params.get(parameter, "read_first")
                if address >= len(words):
                    held[output] = zero(shape)
                elif address not in written or mode == "read_first":
                    held[output] = words[address]
                elif mode == "write_first":
                    held[output] = written[address]
            for address, data in writes:
                words[address] = data
            return dict(held)
        return step
    return build


REFERENCES = {
    "adder": _sum(1), "subtractor": _sum(-1), "multiplier": stateless(_product),
    "gain": componentwise(lambda value, source, target, params: value * params.get("gain", 1)),
    "negate": componentwise(lambda value, source, target, params: -value),
    "abs": stateless(_magnitude), "quantize": stateless(_quantize), "compare": stateless(_compare),
    "bitShiftLeft": stateless(_shift_left), "bitShiftRight": stateless(_shift_right),
    "bitRotate": componentwise(_rotate), "bitConcat": stateless(_concat),
    "bitSlice": componentwise(lambda value, source, target, params:
        pattern(value, source) >> params.get("lo", 0) & (1 << params.get("hi", 7) - params.get("lo", 0) + 1) - 1),
    "logicalNot": componentwise(lambda value, source, target, params:
        ~value if source["signed"] else pattern(~value, source)),
    "logicalAnd": _bitwise(lambda a, b: a & b), "logicalOr": _bitwise(lambda a, b: a | b),
    "logicalXor": _bitwise(lambda a, b: a ^ b),
    "constant": stateless(lambda values, params, inputs, outputs: zero(outputs["dout_0"], params.get("value", 0))),
    "ground": stateless(lambda values, params, inputs, outputs: zero(outputs["dout_0"])),
    "terminate": stateless(lambda values, params, inputs, outputs: {}),
    "assertion": stateless(lambda values, params, inputs, outputs: {}),
    "mux2": stateless(lambda values, params, inputs, outputs: values["din_0" if values["sel"][0][0] else "din_1"]),
    "muxN": stateless(_indexed_mux), "multiportSwitch": stateless(_indexed_mux), "demux2": stateless(_demux),
    "realImagToComplex": stateless(lambda values, params, inputs, outputs:
        [real + imaginary for real, imaginary in zip(values["din_0"], values["din_1"])]),
    "complexToRealImag": stateless(lambda values, params, inputs, outputs:
        {f"dout_{part}": [(lane[part],) for lane in values["din_0"]] for part in range(2)}),
    "lanePack": stateless(lambda values, params, inputs, outputs:
        [lane for index in range(len(inputs)) for lane in values[f"din_{index}"]]),
    "laneUnpack": stateless(_lane_unpack),
    "delay": delay, "accumulator": accumulator, "fir": fir, "nco": nco, "rom": rom,
    "ram": _memory([("din_0", "din_1", "we")], [("din_0", "dout_0", "mode")]),
    "simpleDualRAM": _memory([("din_0", "din_1", "we")], [("din_2", "dout_0", "mode")]),
    "dualRAM": _memory([("din_0", "din_1", "we")], [("din_2", "dout_0", "mode"), ("din_0", "dout_1", "writerMode")]),
    "trueDualRAM": _memory([("din_0", "din_1", "we_a"), ("din_2", "din_3", "we_b")],
                           [("din_0", "dout_0", "modeA"), ("din_2", "dout_1", "modeB")], flag="dout_2"),
}
