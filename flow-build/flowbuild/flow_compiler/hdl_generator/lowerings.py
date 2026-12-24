"""How each block becomes typed hardware operations.

``@lowers`` registers a function under the name that the block's catalog entry gives as ``implementation.lowering``.
With an existing type rule, the compiler needs nothing else to support a block. A function gets a ``Block``, which
gives it the signals of its ports and its parameters, and returns a list of operations.
"""

from dataclasses import dataclass
import re
from typing import Callable

from flow_compiler.block_contracts import get_block_contract_catalog
from flow_compiler.fir_configuration import resolve_fir_coefficients
from flow_compiler.graph_utils import GENERATED_NAMES, GraphIndex, WireNames, expand_port, get_param_value, sanitize_identifier
from flow_compiler.hardware import (BIT, COMPARISONS, Assign, BlockHardware, Check, External, Lookup, Memory, Net, Register,
                                    Shape, Value, cat, compare, constant, mux, select)
from flow_compiler.memory_format import ram_storage_format, resolve_ram_image
from flow_compiler.signal_routing import ROUTING_KINDS, routing_assignments
from flow_compiler.signals import port_format, with_format
from .magnitude import magnitude

RESET = Net(BIT, "self.rst")


@dataclass(frozen=True)
class Lowering:
    generate: Callable[["Block"], list]
    whole: bool = False  # Called once for the block. Otherwise called for each lane and complex component.
    complex_form: Callable[["Block"], list] | None = None  # Lowers the whole block instead if a signal is complex.
    files: Callable[[dict], list[dict]] | None = None  # HDL files that the hardware needs beside it.


LOWERINGS: dict[str, Lowering] = {}


def lowers(*names, **options):
    def register(generate):
        for name in names:
            if name in LOWERINGS:
                raise ValueError(f"Two lowerings are named {name!r}")
            LOWERINGS[name] = Lowering(generate, **options)
        return generate
    return register


def lowering_of(kind: str) -> Lowering:
    contract = get_block_contract_catalog()["blocks"].get(kind)
    if not contract:
        raise ValueError(f"Missing block contract for {kind!r}")
    name = contract["implementation"]["lowering"]
    if name not in LOWERINGS:
        raise ValueError(f"No HDL lowering {name!r} for {kind!r}")
    return LOWERINGS[name]


class Scope:
    """The names in one module: which signal drives each input, and which one each output is."""

    def __init__(self, graph: GraphIndex, drivers: WireNames):
        self.drivers, self.outputs = drivers, graph.output_names
        # A simulation finds signals by name, so the names of ports and the readable aliases count too.
        self.taken = {*GENERATED_NAMES, *graph.output_names.values(), *graph.output_port_names, *graph.aliases.values()}

    def unused(self, name: str) -> str:
        candidate, serial = name, 2
        while candidate in self.taken:
            candidate = f"{name}__{serial}"
            serial += 1
        self.taken.add(candidate)
        return candidate


class Block:
    """What a lowering sees of its block. Ports are given by position or by ID."""

    def __init__(self, node: dict, scope: Scope, inputs: list | None = None, outputs: list | None = None, part: str = ""):
        self.node, self.scope, self.part = node, scope, part
        self.id, self.data = node["id"], node["data"]
        self.input_ports = self.data.get("inputPorts", []) if inputs is None else inputs
        self.output_ports = self.data.get("outputPorts", []) if outputs is None else outputs

    @staticmethod
    def _port(ports, key) -> dict:
        return ports[key] if isinstance(key, int) else next(port for port in ports if port["id"] == key)

    def input(self, key: int | str = 0, suffix: str = "") -> Net:
        port = self._port(self.input_ports, key)
        driver = self.scope.drivers.get((self.id, port["id"] + suffix))
        if driver is None:
            raise ValueError(f"Missing input driver for {self.id}.{port['id'] + suffix}")
        return Net(shape_of(port), driver)

    def output(self, key: int | str = 0, suffix: str = "") -> Net:
        port = self._port(self.output_ports, key)
        return Net(shape_of(port), self.scope.outputs[self.id, port["id"] + suffix])

    def has_input(self, port_id: str) -> bool:
        return any(port["id"] == port_id for port in self.input_ports)

    def parameter(self, name: str):
        return get_param_value(self.node, name)

    def signal(self, name: str, shape: Shape) -> Net:
        """A signal inside the block."""
        return Net(shape, self.scope.unused(sanitize_identifier(name)))

    def lanes(self) -> list[str]:
        """The suffix of each lane."""
        count = max((port_format(port).lanes for port in self.input_ports + self.output_ports), default=1)
        return [f"_{lane}" for lane in range(count)] if count > 1 else [""]

    def controls(self) -> dict[str, Value]:
        """The enable and reset of a register, if the block's parameters ask for them."""
        names = (("enable", "useClockEnable"), ("reset", "useLocalReset"))
        return {port: self.input(port) for port, parameter in names if self.parameter(parameter)}


def shape_of(port: dict) -> Shape:
    """The shape of each physical signal of a port."""
    form = port_format(port)
    return Shape(form.width, form.signed)


def lower_block(node: dict, scope: Scope) -> BlockHardware:
    """The hardware of one block, with every lane and complex component."""
    lowering, block = lowering_of(node["data"]["id"]), Block(node, scope)
    ports = block.input_ports + block.output_ports
    has_complex = any(port_format(port).complex for port in ports)
    count = max((len(expand_port(port)) for port in ports), default=1)
    if lowering.whole or count == 1 and not has_complex:
        operations = lowering.generate(block)
    elif has_complex and lowering.complex_form:
        operations = lowering.complex_form(block)
    else:
        interface = get_block_contract_catalog()["blocks"][node["data"]["id"]]["interface"]
        optional = interface.get("optionalInputs", {})

        def component(port, index):
            expanded = expand_port(port)
            # Only a declared control, or one scalar optional input such as a shift amount, reaches every component.
            if port["id"] in interface["controlInputs"] or port["id"] in optional and len(expanded) == 1:
                return port
            if len(expanded) != count:
                raise ValueError(f"{node['data'].get('name', node['id'])}: incompatible lane count or complexity")
            return {**with_format(port, complex=False, lanes=1), "id": expanded[index]["handleId"]}

        operations = [item for index in range(count) for item in lowering.generate(Block(
            node, scope, *([component(port, index) for port in side] for side in (block.input_ports, block.output_ports)), f"_{index}"))]
    pins = [[make(port["id"], pin["handleId"][len(port["id"]):]) for port in side for pin in expand_port(port)]
            for make, side in ((block.input, block.input_ports), (block.output, block.output_ports))]
    return BlockHardware(node["_flow_path"], *map(tuple, pins), operations)


def _aligned(block: Block, left: Value, right: Value) -> tuple[Value, Value]:
    """Operands with their binary points at the larger fraction width.

    The type rule (``type_inference.infer_add``) defines addition and subtraction on values, so an operand with fewer
    fraction bits is shifted left. Adding raw integers instead silently computes the wrong value.
    """
    fractions = [port_format(port).fraction for port in block.input_ports[:2]]
    return tuple(value << max(fractions) - fraction if fraction < max(fractions) else value
                 for value, fraction in zip((left, right), fractions))


def _complex_arithmetic(operator):
    """Lower complex arithmetic as one operation on each lane, not as two unrelated components."""
    def generate(block):
        operations = []
        for lane in block.lanes():
            def components(index):
                # A real operand has a zero imaginary component, also on the left of a subtraction.
                if port_format(block.input_ports[index]).complex:
                    return [block.input(index, part + lane) for part in ("_re", "_im")]
                return block.input(index, lane), constant(0)

            (ar, ai), (br, bi) = components(0), components(1)
            if operator is _product:
                real, imag = ar * br - ai * bi, ar * bi + ai * br
            else:
                real, imag = (operator(*_aligned(block, *pair)) for pair in ((ar, br), (ai, bi)))
            operations += [Assign(block.output(0, "_re" + lane), real), Assign(block.output(0, "_im" + lane), imag)]
        return operations
    return generate


def _sum(left, right):
    return left + right


def _difference(left, right):
    return left - right


def _product(left, right):
    return left * right


@lowers("adder", complex_form=_complex_arithmetic(_sum))
def lower_adder(block):
    return [Assign(block.output(), _sum(*_aligned(block, block.input(0), block.input(1))))]


@lowers("subtractor", complex_form=_complex_arithmetic(_difference))
def lower_subtractor(block):
    return [Assign(block.output(), _difference(*_aligned(block, block.input(0), block.input(1))))]


@lowers("multiplier", complex_form=_complex_arithmetic(_product))
def lower_multiplier(block):
    return [Assign(block.output(), _product(block.input(0), block.input(1)))]


def _quantize_component(block: Block, suffix: str, tag: str) -> tuple[list, Net]:
    """The operations for one component of one lane, and its overflow flag."""
    source_format, target_format = port_format(block.input_ports[0]), port_format(block.output_ports[0])
    rounding, overflow = str(block.parameter("rounding")), str(block.parameter("overflow"))
    if rounding not in {"floor", "toward_zero", "half_up", "nearest_even"}:
        raise ValueError(f"Unsupported quantize rounding mode: {rounding!r}")
    if overflow not in {"wrap", "saturate"}:
        raise ValueError(f"Unsupported quantize overflow mode: {overflow!r}")

    fraction_delta = target_format.fraction - source_format.fraction
    room = Shape(source_format.width + max(fraction_delta, 0) + 2, True)
    source, scaled = (block.signal(f"{block.id}_quantize_{tag}_{name}", room) for name in ("source", "scaled"))
    magnitude = block.signal(f"{block.id}_quantize_{tag}_magnitude", Shape(room.width))
    overflowed = block.signal(f"{block.id}_quantize_{tag}_overflowed", BIT)
    operations = [Assign(source, _as_number(block.input(0, suffix)))]
    negative = compare("<", source, 0)

    if fraction_delta >= 0:
        value = source << fraction_delta if fraction_delta else source
    else:
        shift = -fraction_delta
        if rounding == "floor":
            value = source >> shift
        elif rounding == "half_up":
            value = (source + (1 << (shift - 1))) >> shift
        else:
            operations.append(Assign(magnitude, mux(negative, -source, source)))
            rounded = magnitude >> shift
            if rounding == "nearest_even":
                half = 1 << (shift - 1)
                remainder = magnitude & ((1 << shift) - 1)
                rounded = rounded + (compare(">", remainder, half) | compare("==", remainder, half) & rounded[0:1])
            value = mux(negative, -rounded, rounded)

    modulus = 1 << target_format.width
    minimum = -(modulus >> 1) if target_format.signed else 0
    maximum = (modulus >> 1) - 1 if target_format.signed else modulus - 1
    below, above = compare("<", scaled, minimum), compare(">", scaled, maximum)
    kept = mux(below, minimum, mux(above, maximum, scaled)) if overflow == "saturate" else scaled
    return [*operations, Assign(scaled, value), Assign(overflowed, below | above),
            Assign(block.output(0, suffix), kept)], overflowed


@lowers("quantize", whole=True)
def lower_quantize(block):
    operations = []
    for lane in block.lanes():
        flags = []
        for component in (("re", "im") if port_format(block.input_ports[0]).complex else (None,)):
            part, flag = _quantize_component(block, (f"_{component}" if component else "") + lane, f"{component or 'real'}{lane}")
            operations += part
            flags.append(flag)
        operations.append(Assign(block.output(1, lane), flags[0] | flags[1] if len(flags) > 1 else flags[0]))
    return operations


@lowers("bit_shift_left")
def lower_bit_shift_left(block):
    source, output = block.input(), block.output()
    if not block.has_input("amount"):
        return [Assign(output, source << block.parameter("amount"))]
    # An n-bit amount makes a 2**n-bit intermediate, so shift only by amounts that can leave a bit.
    amount, width = block.input("amount"), output.shape.width
    used = max(1, (width - 1).bit_length())
    return [Assign(output, mux(compare(">=", amount, width), 0, source << amount[0:used]))]


@lowers("bit_shift_right")
def lower_bit_shift_right(block):
    source = block.input()
    amount = block.input("amount") if block.has_input("amount") else block.parameter("amount")
    # An unsigned value has no sign bit to extend: an "arithmetic" shift of it is a logical shift.
    return [Assign(block.output(), (source if block.parameter("arithmetic") else source.as_unsigned()) >> amount)]


@lowers("bit_concat")
def lower_bit_concat(block):
    # The first input is the most significant, as in Verilog. The first operand of cat is the least significant.
    return [Assign(block.output(), cat(*(block.input(index) for index in reversed(range(len(block.input_ports))))))]


@lowers("logical_and")
def lower_logical_and(block):
    return [Assign(block.output(), block.input(0) & block.input(1))]


@lowers("logical_or")
def lower_logical_or(block):
    return [Assign(block.output(), block.input(0) | block.input(1))]


@lowers("logical_xor")
def lower_logical_xor(block):
    return [Assign(block.output(), block.input(0) ^ block.input(1))]


def _as_number(value: Value) -> Value:
    """A signed value with the same number. An unsigned one gains a zero sign bit."""
    return value if value.shape.signed else cat(value, constant(0, BIT)).as_signed()


COMPARE_OPERATORS = dict(zip(("eq", "ne", "lt", "le", "gt", "ge"), COMPARISONS))


@lowers("compare")
def lower_compare(block):
    """Compare two real signals as numbers, so that 0.5 equals 0.5 in any format."""
    operation = str(block.parameter("operation"))
    if operation not in COMPARE_OPERATORS:
        raise ValueError(f"Unsupported compare operation: {operation!r}")
    left, right = _aligned(block, _as_number(block.input(0)), _as_number(block.input(1)))
    return [Assign(block.output(), compare(COMPARE_OPERATORS[operation], left, right))]


@lowers("logical_not")
def lower_logical_not(block):
    return [Assign(block.output(), ~block.input())]


@lowers("constant")
def lower_constant(block):
    output = block.output()
    return [Assign(output, constant(block.parameter("value"), output.shape))]


@lowers("ground")
def lower_ground(block):
    return [Assign(block.output(), constant(0))]


@lowers("mux2")
def lower_mux2(block):
    return [Assign(block.output(), mux(block.input(0), block.input(1), block.input(2)))]


@lowers("mux_n", "multiport_switch")
def lower_mux_n(block):
    cases = [block.input(index + 1) for index in range(block.parameter("numInputs"))]
    return [Assign(block.output(), select(block.input(0), cases))]


@lowers("demux2")
def lower_demux2(block):
    selector, source = block.input(0), block.input(1)
    return [Assign(block.output(0), mux(selector, 0, source)), Assign(block.output(1), mux(selector, source, 0))]


@lowers("delay")
def lower_delay(block):
    source, output = block.input(), block.output()
    count, initial = block.parameter("delay"), block.parameter("initialValue")
    if count == 0:
        return [Assign(output, source)]
    if count == 1:
        return [Register(output, source, initial, **block.controls(), reset_value=initial)]
    stages = [block.signal(f"{output.name}_sr_{index}", output.shape) for index in range(count)]
    return [*(Register(stage, value, initial, **block.controls(), reset_value=initial)
              for stage, value in zip(stages, [source, *stages])), Assign(output, stages[-1])]


@lowers("accumulator")
def lower_accumulator(block):
    output, initial = block.output(), block.parameter("initialValue")
    return [Register(output, output + block.input(), initial, **block.controls(), reset_value=initial)]


@lowers("fir")
def lower_fir(block):
    """Registers hold earlier samples and the result, so the output after an edge is y[n]."""
    source, output = block.input(), block.output()
    coefficients, fraction, symmetric = resolve_fir_coefficients(block.data.get("params", []))
    if port_format(block.input_ports[0]).fraction != port_format(block.output_ports[0]).fraction:
        raise ValueError("FIR input and output fraction bits must match; use an explicit Quantize block")
    count, initial = len(coefficients), block.parameter("initialValue")
    history = [block.signal(f"{block.id}_fir_sr{block.part}_{index}", source.shape) for index in range(count - 1)]
    samples = [source, *history]
    if symmetric:
        # Samples with the same coefficient share a multiplier. The sum has one more bit.
        terms = [(samples[index] + samples[-1 - index]) * coefficients[index] for index in range(count // 2)]
        if count % 2:
            terms.append(samples[count // 2] * coefficients[count // 2])
    else:
        terms = [sample * coefficient for sample, coefficient in zip(samples, coefficients)]
    total = terms[0]
    for term in terms[1:]:
        total = total + term
    controls = block.controls()
    return [Register(output, total >> fraction, **controls),
            *(Register(stage, sample, initial, **controls, reset_value=initial) for stage, sample in zip(history, samples))]


@lowers("gain")
def lower_gain(block):
    return [Assign(block.output(), block.input() * block.parameter("gain"))]


@lowers("negate")
def lower_negate(block):
    return [Assign(block.output(), -block.input())]


def _magnitude(block):
    operations = []
    for lane in block.lanes():
        def signal(name, shape, stem=f"{block.id}_mag{lane}_"):
            return block.signal(stem + name, shape)
        operations += magnitude(signal, block.input(0, "_re" + lane), block.input(0, "_im" + lane), block.output(0, lane))
    return operations


@lowers("abs", complex_form=_magnitude)
def lower_abs(block):
    source = block.input()
    return [Assign(block.output(), mux(compare("<", source, 0), -source, source))]


@lowers("bit_slice")
def lower_bit_slice(block):
    return [Assign(block.output(), block.input()[block.parameter("lo"):block.parameter("hi") + 1])]


@lowers("bit_rotate")
def lower_bit_rotate(block):
    source, output = block.input(), block.output()
    width = output.shape.width
    left = block.parameter("amount") % width
    if left == 0:
        return [Assign(output, source)]
    low = left if block.parameter("direction") == "right" else width - left
    return [Assign(output, cat(source[low:width], source[0:low]))]


@lowers("nco")
def lower_nco(block):
    """
    A phase accumulator and a sine table.

    The table holds a quarter of a wave, sampled in the middle of each step, so reading it backwards gives exact
    symmetry. Its 2^(lut_size - 2) words cover angles from 0 to pi/2. Below the bits that `phase_trunc` ignores, the
    top two bits of the phase give the quadrant and the next ones the address. A sine reads the table forwards
    in even quadrants and backwards in odd ones, and a cosine the other way round.
    """
    phase_width, output_width = block.parameter("accum_width"), block.parameter("output_width")
    top, bits = phase_width - block.parameter("phase_trunc"), block.parameter("lut_size") - 2
    depth = 1 << bits
    peak = (1 << (output_width - 1)) - 1  # Not -2^(N-1), so that a sign change is exact.
    contents = (f"[round(__import__('math').sin(__import__('math').pi / 2 * (i + 0.5) / {depth}) * {peak})"
                f" for i in range({depth})]")

    stem = sanitize_identifier(block.id)
    phase = block.signal(f"_phase_{stem}", Shape(phase_width))
    quadrant = block.signal(f"_quad_{stem}", Shape(2))
    address, mirrored = (block.signal(f"_{name}_{stem}", Shape(bits)) for name in ("addr", "mirror"))
    forwards, backwards = (block.signal(f"_{name}_{stem}", Shape(output_width, True)) for name in ("raw", "rawm"))
    return [
        Register(phase, phase + block.input()),
        Assign(quadrant, phase[top - 2:top]),
        Assign(address, phase[top - 2 - bits:top - 2]),
        Assign(mirrored, constant(depth - 1) - address),
        Lookup(block.scope.unused(f"_sine_rom_{stem}"), contents, depth, ((forwards, address), (backwards, mirrored))),
        Assign(block.output(0), select(quadrant, [forwards, backwards, -forwards, -backwards])),
        Assign(block.output(1), select(quadrant, [backwards, -forwards, -backwards, forwards])),
    ]


def _blackbox_files(node):
    content, language = get_param_value(node, "hdl_content"), get_param_value(node, "hdl_language")
    extension = {"systemverilog": ".sv", "vhdl": ".vhd", "amaranth": ".py"}.get(language, ".v")
    return [{"filename": f"{get_param_value(node, 'module_name')}{extension}", "content": content}] if content else []


@lowers("blackbox_instance", files=_blackbox_files)
def lower_blackbox(block):
    module = block.parameter("module_name")
    if not isinstance(module, str) or not re.fullmatch(r"[a-zA-Z_][a-zA-Z_0-9$]*", module):
        raise ValueError(f"Invalid external HDL module name on {block.id}")
    names = [[port["id"] for port in ports] for ports in (block.input_ports, block.output_ports)]
    if any(not re.fullmatch(r"[a-zA-Z_0-9]+", name) for side in names for name in side):
        raise ValueError(f"Invalid external HDL port identifier on {block.id}")
    return [External(block.scope.unused(sanitize_identifier(block.id)), module, tuple((name, block.input(name)) for name in names[0]),
                     tuple((name, block.output(name)) for name in names[1]))]


# Lowering -> class, port that each input drives, attribute that each data output reads, and registers to save.
MEMORIES = {
    "rom": ("_FlowROMKernel", ("addr",), ("data",), {"read": "read.data", "valid": "valid"}),
    "ram": ("_FlowRAMKernel", ("addr", "write_data", "write_enable"), ("data",), {"read": "read.data", "valid": "valid"}),
    "simpleDualRAM": ("_FlowSimpleDualRAMKernel", ("addr", "write_data", "read_addr", "write_enable"), ("data",),
                      {"read": "read.data", "valid": "valid"}),
    "dualRAM": ("_FlowDualRAMKernel", ("addr", "write_data", "read_addr", "write_enable"), ("data", "writer_data"),
                {"read": "read.data", "valid": "valid", "writer_read": "writer_read.data", "writer_valid": "writer_valid"}),
    "trueDualRAM": ("_FlowTrueDualRAMKernel", ("addr_a", "write_data_a", "addr_b", "write_data_b", "we_a", "we_b"),
                    ("data_a", "data_b"), {"read_0": "reads[0].data", "read_1": "reads[1].data", "valid_0": "valids[0]",
                                           "valid_1": "valids[1]", "collision": "collision"}),
}
MEMORY_OPTIONS = {"mode": "mode", "writerMode": "writer_mode", "modeA": "mode_a", "modeB": "mode_b"}


@lowers(*MEMORIES, whole=True)
def lower_memory(block):
    """One memory for all components. It stores a complex sample as one word, with the real part in the high bits."""
    contract = get_block_contract_catalog()["blocks"][block.data["id"]]
    kind = contract["implementation"]["lowering"]
    kernel, pins, reads, registers = MEMORIES[kind]
    width, signed = ram_storage_format(block.output_ports[0])
    words = [int(word.strip()) for word in str(block.parameter("words")).split(",")]
    if kind != "rom":
        words = resolve_ram_image(words, block.parameter("depth"))
    options = {"width": width, "words": words, "signed_data": signed,
               **{option: block.parameter(name) for name, option in MEMORY_OPTIONS.items() if name in contract["parameters"]}}
    name = block.scope.unused(f"_{block.data['id']}_{sanitize_identifier(block.id)}")
    saved = tuple((block.scope.unused(f"{name}_{suffix}"), attribute) for suffix, attribute in registers.items())

    def driver(index):
        if port_format(block.input_ports[index]).complex:
            return cat(block.input(index, "_im"), block.input(index, "_re"))
        return block.input(index)

    # A ROM read can be held by a clock enable, like the CE pin of a vendor's block RAM.
    enable = block.input("enable") if kind == "rom" and block.parameter("useClockEnable") else constant(1)
    inputs = [*((pin, driver(index)) for index, pin in enumerate(pins)), ("enable", enable), ("reset", RESET)]
    outputs, operations = [], []
    for index, attribute in enumerate(reads):
        word = Net(Shape(width, signed), f"{name}.{attribute}")
        outputs.append(word)
        form = port_format(block.output_ports[index])
        if form.complex:
            operations += [Assign(block.output(index, "_re"), word[form.width:2 * form.width]),
                           Assign(block.output(index, "_im"), word[0:form.width])]
        else:
            operations.append(Assign(block.output(index), word))
    collision = "collision" if kind == "trueDualRAM" else None
    if collision:
        outputs.append(Net(BIT, f"{name}.{collision}"))
        operations.append(Assign(block.output(2), outputs[-1]))
    return [Memory(name, kernel, options, tuple(inputs), tuple(outputs), saved, kind != "rom", collision),
            *operations]


@lowers(*ROUTING_KINDS, whole=True)
def lower_routing(block):
    def pin(make, ports, handle):
        port = next(port for port in ports if handle in [item["handleId"] for item in expand_port(port)])
        return make(port["id"], handle[len(port["id"]):])
    return [Assign(pin(block.output, block.output_ports, output), pin(block.input, block.input_ports, source))
            for output, source in routing_assignments(block.node)]


@lowers("assertion", whole=True)
def lower_assertion(block):
    """An assertion watches the simulated design. Exported hardware contains no logic for it."""
    holds = None
    for lane in block.lanes():
        lane_holds = compare("!=", block.input(0, lane), 0)
        holds = lane_holds if holds is None else holds & lane_holds
    if block.parameter("useClockEnable"):
        holds = holds | compare("==", block.input("enable"), 0)
    return [Check(holds, block.parameter("message"))]


@lowers("terminate")
def lower_terminate(block):
    return []
