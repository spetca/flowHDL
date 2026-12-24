"""How each block becomes Amaranth statements.

``@lowers`` registers a function under the name that the block's catalog entry gives as ``implementation.lowering``.
Nothing else in the compiler has to know that a block exists. A function gets the graph node, the expression that
drives each input, and the name of each output wire. It returns the lines to place in ``elaborate``, without
indentation.
"""

from dataclasses import dataclass
import re
from typing import Callable

from flow_compiler.block_contracts import get_block_contract_catalog
from flow_compiler.fir_configuration import resolve_fir_coefficients
from flow_compiler.graph_utils import WireNames, amaranth_shape, expand_port, get_param_value, sanitize_identifier
from flow_compiler.memory_format import ram_storage_format, resolve_ram_image
from flow_compiler.signal_routing import ROUTING_KINDS, routing_assignments
from flow_compiler.signals import port_format
from .magnitude import magnitude_lines


@dataclass(frozen=True)
class Lowering:
    generate: Callable[..., list[str]]
    whole: bool = False  # Called once for the block. Otherwise called for each lane and complex component.
    complex_form: Callable[..., list[str]] | None = None  # Lowers the whole block instead if a signal is complex.
    simulation: bool = False  # `generate` also gets whether the hardware is for simulation, to expose its state.
    reset_value: Callable[[dict], int] | None = None  # What the output holds at reset, if the output is a register.
    files: Callable[[dict], list[dict]] | None = None  # HDL files that the hardware needs beside it.

    def lines(self, node, signal_map, nets, simulation_mode) -> list[str]:
        return self.generate(node, signal_map, nets, *([simulation_mode] if self.simulation else []))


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


def _memory_input(node, index, signal_map):
    port = node['data']['inputPorts'][index]
    handle = _ip(node, index)
    if port_format(port).complex:
        # Cat places its first argument in the low bits.
        return f"Cat({_in(node['id'], handle + '_im', signal_map)}, {_in(node['id'], handle + '_re', signal_map)})"
    return _in(node['id'], handle, signal_map)


def _memory_output(node, index, expression, nets):
    port = node['data']['outputPorts'][index]
    handle = _op(node, index)
    form = port_format(port)
    if form.complex:
        width = form.width
        return [f"m.d.comb += {_out(node['id'], handle + '_re', nets)}.eq({expression}[{width}:{2*width}])",
                f"m.d.comb += {_out(node['id'], handle + '_im', nets)}.eq({expression}[:{width}])"]
    return [f"m.d.comb += {_out(node['id'], handle, nets)}.eq({expression})"]

def _subscriptable(sig: str) -> str:
    """Wrap bare integer literals so they can be subscripted in Amaranth.
    0[lo:hi] is invalid Python; Const(0)[lo:hi] is legal Amaranth.
    """
    try:
        int(sig)
        return f"Const({sig})"
    except ValueError:
        return sig


def _in(node_id, port_id, signal_map):
    sig = signal_map.get((node_id, port_id))
    if sig is None:
        raise ValueError(f"Missing input driver for {node_id}.{port_id}")
    return sig


def _ip(node, index, fallback="din_0"):
    """Input port ID by index from node data."""
    ports = node["data"].get("inputPorts", [])
    return ports[index]["id"] if len(ports) > index else fallback


def _op(node, index, fallback="dout_0"):
    """Output port ID by index from node data."""
    ports = node["data"].get("outputPorts", [])
    return ports[index]["id"] if len(ports) > index else fallback


def _out(node_id: str, port_id: str, nets: WireNames) -> str:
    return nets[node_id, port_id]


def _binary_point_aligned(node, signal_map, left, right):
    """Operand expressions with binary points aligned to the larger fraction width.

    The arithmetic inference contract (``type_inference.infer_add``) defines addition and subtraction
    on values, so an operand with fewer fraction bits is shifted left. Adding raw integers instead
    silently computes the wrong value whenever fraction widths differ.
    """
    ports = node["data"].get("inputPorts", [])
    fractions = [port_format(ports[i]).fraction for i in (0, 1)]
    common = max(fractions)
    operands = []
    for source, fraction in zip((left, right), fractions):
        shift = common - fraction
        operands.append(f"({source} << {shift})" if shift else source)
    return operands


def _complex_arithmetic(operator):
    """Lower complex arithmetic as one operation on each lane, not as two unrelated components."""
    def generate(node, signal_map, nets):
        nid = node["id"]
        inputs, output = node["data"]["inputPorts"], node["data"]["outputPorts"][0]
        lanes = port_format(output).lanes
        lines = []
        for suffix in ([f"_{lane}" for lane in range(lanes)] if lanes > 1 else [""]):
            def components(port):
                # A real operand has a zero imaginary component, also on the left of a subtraction.
                if port_format(port).complex:
                    return [_in(nid, f"{port['id']}_{part}{suffix}", signal_map) for part in ("re", "im")]
                return _in(nid, port["id"] + suffix, signal_map), "Const(0)"

            (ar, ai), (br, bi) = components(inputs[0]), components(inputs[1])
            if operator == "*":
                real, imag = f"({ar} * {br}) - ({ai} * {bi})", f"({ar} * {bi}) + ({ai} * {br})"
            else:
                real, imag = (f" {operator} ".join(_binary_point_aligned(node, signal_map, *pair))
                              for pair in ((ar, br), (ai, bi)))
            lines += [f"m.d.comb += {_out(nid, output['id'] + part + suffix, nets)}.eq({value})"
                      for part, value in (("_re", real), ("_im", imag))]
        return lines
    return generate


@lowers("adder", complex_form=_complex_arithmetic("+"))
def gen_adder(node, signal_map, nets):
    nid = node["id"]
    a, b = _binary_point_aligned(node, signal_map, _in(nid, _ip(node,0), signal_map), _in(nid, _ip(node,1), signal_map))
    return [f"m.d.comb += {_out(nid, _op(node,0), nets)}.eq({a} + {b})"]


@lowers("subtractor", complex_form=_complex_arithmetic("-"))
def gen_subtractor(node, signal_map, nets):
    nid = node["id"]
    a, b = _binary_point_aligned(node, signal_map, _in(nid, _ip(node,0), signal_map), _in(nid, _ip(node,1), signal_map))
    return [f"m.d.comb += {_out(nid, _op(node,0), nets)}.eq({a} - {b})"]


@lowers("multiplier", complex_form=_complex_arithmetic("*"))
def gen_multiplier(node, signal_map, nets):
    nid = node["id"]
    return [f"m.d.comb += {_out(nid, _op(node,0), nets)}.eq({_in(nid, _ip(node,0), signal_map)} * {_in(nid, _ip(node,1), signal_map)})"]


def _gen_quantize_component(node, signal_map, nets, input_handle, output_handle, tag):
    """Return lowering lines and the temporary overflow expression for one component/lane."""
    nid = node["id"]
    input_port = node["data"]["inputPorts"][0]
    output_port = node["data"]["outputPorts"][0]
    source_format = port_format(input_port)
    target_format = port_format(output_port)
    rounding = str(get_param_value(node, "rounding"))
    overflow = str(get_param_value(node, "overflow"))
    if rounding not in {"floor", "toward_zero", "half_up", "nearest_even"}:
        raise ValueError(f"Unsupported quantize rounding mode: {rounding!r}")
    if overflow not in {"wrap", "saturate"}:
        raise ValueError(f"Unsupported quantize overflow mode: {overflow!r}")

    source = _in(nid, input_handle, signal_map)
    output = _out(nid, output_handle, nets)
    fraction_delta = target_format.fraction - source_format.fraction
    calc_width = source_format.width + max(fraction_delta, 0) + 2
    stem = sanitize_identifier(f"{nid}_quantize_{tag}")
    source_temp = f"{stem}_source"
    magnitude = f"{stem}_magnitude"
    scaled = f"{stem}_scaled"
    overflowed = f"{stem}_overflowed"
    source_expr = (
        f"{_subscriptable(source)}.as_signed()"
        if source_format.signed
        else f"Cat({_subscriptable(source)}, Const(0, 1)).as_signed()"
    )
    lines = [
        f"{source_temp} = Signal(signed({calc_width}), name=\"{source_temp}\")",
        f"{magnitude} = Signal(unsigned({calc_width}), name=\"{magnitude}\")",
        f"{scaled} = Signal(signed({calc_width}), name=\"{scaled}\")",
        f"{overflowed} = Signal(name=\"{overflowed}\")",
        f"m.d.comb += {source_temp}.eq({source_expr})",
        f"m.d.comb += {magnitude}.eq(Mux({source_temp} < 0, -{source_temp}, {source_temp}))",
    ]

    if fraction_delta >= 0:
        scaled_expr = f"{source_temp} << {fraction_delta}" if fraction_delta else source_temp
    else:
        shift = -fraction_delta
        if rounding == "floor":
            scaled_expr = f"{source_temp} >> {shift}"
        elif rounding == "toward_zero":
            scaled_expr = f"Mux({source_temp} < 0, -({magnitude} >> {shift}), {magnitude} >> {shift})"
        elif rounding == "half_up":
            scaled_expr = f"({source_temp} + {1 << (shift - 1)}) >> {shift}"
        else:
            mask = (1 << shift) - 1
            half = 1 << (shift - 1)
            quotient = f"({magnitude} >> {shift})"
            remainder = f"({magnitude} & {mask})"
            increment = f"(({remainder} > {half}) | (({remainder} == {half}) & {quotient}[0]))"
            rounded = f"({quotient} + {increment})"
            scaled_expr = f"Mux({source_temp} < 0, -{rounded}, {rounded})"

    modulus = 1 << target_format.width
    minimum = -(1 << (target_format.width - 1)) if target_format.signed else 0
    maximum = (1 << (target_format.width - 1)) - 1 if target_format.signed else modulus - 1
    lines += [
        f"m.d.comb += {scaled}.eq({scaled_expr})",
        f"m.d.comb += {overflowed}.eq(({scaled} < {minimum}) | ({scaled} > {maximum}))",
    ]
    if overflow == "saturate":
        lines.append(f"m.d.comb += {output}.eq(Mux({scaled} < {minimum}, {minimum}, Mux({scaled} > {maximum}, {maximum}, {scaled})))")
    else:
        lines.append(f"m.d.comb += {output}.eq({scaled})")
    return lines, overflowed


@lowers("quantize", whole=True)
def gen_quantize(node, signal_map, nets):
    data = node["data"]
    input_port = data.get("inputPorts", [{}])[0]
    value_port = data.get("outputPorts", [{}])[0]
    overflow_port = data.get("outputPorts", [{}, {}])[1]
    form = port_format(input_port)
    samples_per_cycle = form.lanes
    lines = []
    for lane in range(samples_per_cycle):
        lane_suffix = f"_{lane}" if samples_per_cycle > 1 else ""
        component_overflows = []
        for component in (("re", "im") if form.complex else (None,)):
            component_suffix = f"_{component}" if component else ""
            physical_suffix = component_suffix + lane_suffix
            component_lines, overflowed = _gen_quantize_component(
                node,
                signal_map,
                nets,
                f"{input_port['id']}{physical_suffix}",
                f"{value_port['id']}{physical_suffix}",
                f"{component or 'real'}{lane_suffix}",
            )
            lines.extend(component_lines)
            component_overflows.append(overflowed)
        overflow_handle = f"{overflow_port['id']}{lane_suffix}"
        lines.append(f"m.d.comb += {_out(node['id'], overflow_handle, nets)}.eq({' | '.join(component_overflows)})")
    return lines


@lowers("bit_shift_left")
def gen_bit_shift_left(node, signal_map, nets):
    nid = node["id"]
    has_port = any(p["id"] == "amount" for p in node["data"].get("inputPorts", []))
    source = _in(nid, _ip(node, 0), signal_map)
    if not has_port:
        return [f"m.d.comb += {_out(nid, _op(node,0), nets)}.eq({source} << {get_param_value(node, 'amount')})"]
    amount = _in(nid, "amount", signal_map)
    # An n-bit amount makes a 2**n-bit intermediate, so shift only by amounts that can leave a bit.
    width = port_format(node["data"]["outputPorts"][0]).width
    used = max(1, (width - 1).bit_length())
    return [f"m.d.comb += {_out(nid, _op(node,0), nets)}.eq(Mux({amount} >= {width}, 0, {source} << {amount}[:{used}]))"]


@lowers("bit_shift_right")
def gen_bit_shift_right(node, signal_map, nets):
    nid = node["id"]
    has_port = any(p["id"] == "amount" for p in node["data"].get("inputPorts", []))
    amount = _in(nid, "amount", signal_map) if has_port else get_param_value(node, "amount")
    # An unsigned value has no sign bit to extend: an "arithmetic" shift of it is a logical shift.
    arithmetic = get_param_value(node, "arithmetic") and port_format(node["data"]["inputPorts"][0]).signed
    in_raw = _in(nid, _ip(node, 0), signal_map)
    if arithmetic:
        in_sig = _subscriptable(in_raw)
        expr = f"{in_sig}.as_signed() >> {amount}"
    else:
        expr = f"{_subscriptable(in_raw)}.as_unsigned() >> {amount}"
    return [f"m.d.comb += {_out(nid, _op(node,0), nets)}.eq({expr})"]


@lowers("bit_concat")
def gen_bit_concat(node, signal_map, nets):
    nid = node["id"]
    # Amaranth Cat(a, b) → a is LSBs, b is MSBs.
    # Input ports are MSB-first (Verilog convention), so reverse for Cat.
    ports = node["data"].get("inputPorts", [])
    signals = [_in(nid, p["id"], signal_map) for p in reversed(ports)]
    return [f"m.d.comb += {_out(nid, _op(node,0), nets)}.eq(Cat({', '.join(signals)}))"]


@lowers("logical_and")
def gen_logical_and(node, signal_map, nets):
    nid = node["id"]
    return [f"m.d.comb += {_out(nid, _op(node,0), nets)}.eq({_in(nid, _ip(node,0), signal_map)} & {_in(nid, _ip(node,1), signal_map)})"]


@lowers("logical_or")
def gen_logical_or(node, signal_map, nets):
    nid = node["id"]
    return [f"m.d.comb += {_out(nid, _op(node,0), nets)}.eq({_in(nid, _ip(node,0), signal_map)} | {_in(nid, _ip(node,1), signal_map)})"]


@lowers("logical_xor")
def gen_logical_xor(node, signal_map, nets):
    nid = node["id"]
    return [f"m.d.comb += {_out(nid, _op(node,0), nets)}.eq({_in(nid, _ip(node,0), signal_map)} ^ {_in(nid, _ip(node,1), signal_map)})"]


COMPARE_OPERATORS = {"eq": "==", "ne": "!=", "lt": "<", "le": "<=", "gt": ">", "ge": ">="}


@lowers("compare")
def gen_compare(node, signal_map, nets):
    """Numeric comparison of two real signals as values, not bit patterns.

    Signedness is honoured (an unsigned operand gains a zero sign bit) and operands with different
    fraction widths are aligned to the larger fraction first, so ``0.5`` equals ``0.5`` in any format.
    """
    nid = node["id"]
    operation = str(get_param_value(node, "operation"))
    if operation not in COMPARE_OPERATORS:
        raise ValueError(f"Unsupported compare operation: {operation!r}")
    ports = node["data"]["inputPorts"][:2]
    formats = [port_format(port) for port in ports]
    common_fraction = max(form.fraction for form in formats)
    operands = []
    for index, form in enumerate(formats):
        signal = _subscriptable(_in(nid, _ip(node, index), signal_map))
        value = f"{signal}.as_signed()" if form.signed else f"Cat({signal}, Const(0, 1)).as_signed()"
        shift = common_fraction - form.fraction
        operands.append(f"({value} << {shift})" if shift else f"({value})")
    return [f"m.d.comb += {_out(nid, _op(node, 0), nets)}.eq({operands[0]} {COMPARE_OPERATORS[operation]} {operands[1]})"]


@lowers("logical_not")
def gen_logical_not(node, signal_map, nets):
    nid = node["id"]
    return [f"m.d.comb += {_out(nid, _op(node,0), nets)}.eq(~{_in(nid, _ip(node,0), signal_map)})"]


@lowers("constant")
def gen_constant(node, signal_map, nets):
    nid = node["id"]
    value = get_param_value(node, "value")
    shape = amaranth_shape(node["data"]["outputPorts"][0])
    return [f"m.d.comb += {_out(nid, _op(node,0), nets)}.eq(Const({value}, {shape}))"]


@lowers("mux2")
def gen_mux2(node, signal_map, nets):
    nid = node["id"]
    # inputPorts: [sel, din_0/a, din_1/b]
    ip = node["data"].get("inputPorts", [])
    sel_id = ip[0]["id"] if ip else "sel"
    a_id   = ip[1]["id"] if len(ip) > 1 else "din_0"
    b_id   = ip[2]["id"] if len(ip) > 2 else "din_1"
    sel = _in(nid, sel_id, signal_map)
    a   = _in(nid, a_id, signal_map)
    b   = _in(nid, b_id, signal_map)
    return [f"m.d.comb += {_out(nid, _op(node,0), nets)}.eq(Mux({sel}, {a}, {b}))"]


@lowers("mux_n")
def gen_mux_n(node, signal_map, nets):
    nid = node["id"]
    ip = node["data"].get("inputPorts", [])
    sel_id = ip[0]["id"] if ip else "sel"
    sel = _in(nid, sel_id, signal_map)
    out = _out(nid, _op(node, 0), nets)
    n = int(get_param_value(node, "numInputs"))
    data_ports = ip[1:n + 1]  # everything after sel
    lines = [f"with m.Switch({sel}):"]
    for i, port in enumerate(data_ports):
        d = _in(nid, port["id"], signal_map)
        lines += [f"    with m.Case({i}):", f"        m.d.comb += {out}.eq({d})"]
    lines += ["    with m.Default():", f"        m.d.comb += {out}.eq(0)"]
    return lines


@lowers("demux2")
def gen_demux2(node, signal_map, nets):
    nid = node["id"]
    ip = node["data"].get("inputPorts", [])
    sel_id = ip[0]["id"] if ip else "sel"
    in_id  = ip[1]["id"] if len(ip) > 1 else "din_0"
    sel = _in(nid, sel_id, signal_map)
    in_sig = _in(nid, in_id, signal_map)
    a = _out(nid, _op(node, 0), nets)
    b = _out(nid, _op(node, 1, "dout_1"), nets)
    return [
        f"m.d.comb += {a}.eq(Mux({sel}, 0, {in_sig}))",
        f"m.d.comb += {b}.eq(Mux({sel}, {in_sig}, 0))",
    ]


@lowers("multiport_switch")
def gen_multiport_switch(node, signal_map, nets):
    return gen_mux_n(node, signal_map, nets)  # same structure


def _delay_reset_value(node):
    """A longer delay holds the initial value in stages of its own, not in its output."""
    return get_param_value(node, "initialValue") if get_param_value(node, "delay") == 1 else 0


@lowers("delay", simulation=True, reset_value=_delay_reset_value)
def gen_delay(node, signal_map, nets, simulation_mode):
    nid = node["id"]
    in_sig = _in(nid, _ip(node, 0), signal_map)
    out = _out(nid, _op(node, 0), nets)
    n = int(get_param_value(node, "delay"))
    shape = amaranth_shape(node["data"]["outputPorts"][0])
    initial_value = int(get_param_value(node, "initialValue"))
    use_enable = bool(get_param_value(node, "useClockEnable"))
    use_local_reset = bool(get_param_value(node, "useLocalReset"))
    input_ports = node["data"].get("inputPorts", [])
    enable_port = next((port for port in input_ports if port.get("id") == "enable"), None)
    reset_port = next((port for port in input_ports if port.get("id") == "reset"), None)
    enable = _in(nid, enable_port["id"], signal_map) if enable_port else "0"
    local_reset = _in(nid, reset_port["id"], signal_map) if reset_port else "0"

    if n == 0:
        return [f"m.d.comb += {out}.eq({in_sig})  # Delay 0 (passthrough)"]

    if n == 1:
        lines = []
        if simulation_mode:
            lines.append(f"self._state_sigs[\"{out}\"] = {out}")
        if use_local_reset:
            lines += [f"with m.If({local_reset}):", f"    m.d.sync += {out}.eq({initial_value})"]
            if use_enable:
                lines += [f"with m.Elif({enable}):", f"    m.d.sync += {out}.eq({in_sig})"]
            else:
                lines += ["with m.Else():", f"    m.d.sync += {out}.eq({in_sig})"]
        elif use_enable:
            lines += [f"with m.If({enable}):", f"    m.d.sync += {out}.eq({in_sig})"]
        else:
            lines.append(f"m.d.sync += {out}.eq({in_sig})")
        return lines

    # N-stage shift register — use output signal name as base so each parallel
    # lane gets a unique SR even though all lanes share the same node id.
    sr = f"{sanitize_identifier(out)}_sr"
    lines = [f"{sr} = [Signal({shape}, init={initial_value}, name=f\"{sr}_{{i}}\") for i in range({n})]"]
    if simulation_mode:
        # Expose each stage so state can be restored between tick calls
        for i in range(n):
            lines.append(f"self._sigs[\"{sr}_{i}\"] = {sr}[{i}]")
            lines.append(f"self._state_sigs[\"{sr}_{i}\"] = {sr}[{i}]")
    assignment_indent = ""
    if use_local_reset:
        lines.append(f"with m.If({local_reset}):")
        for i in range(n):
            lines.append(f"    m.d.sync += {sr}[{i}].eq({initial_value})")
        if use_enable:
            lines.append(f"with m.Elif({enable}):")
            assignment_indent = "    "
        else:
            lines.append("with m.Else():")
            assignment_indent = "    "
    elif use_enable:
        lines.append(f"with m.If({enable}):")
        assignment_indent = "    "

    if use_enable or use_local_reset:
        lines.append(f"{assignment_indent}m.d.sync += {sr}[0].eq({in_sig})")
        for i in range(1, n):
            lines.append(f"{assignment_indent}m.d.sync += {sr}[{i}].eq({sr}[{i-1}])")
    else:
        lines.append(f"m.d.sync += {sr}[0].eq({in_sig})")
        for i in range(1, n):
            lines.append(f"m.d.sync += {sr}[{i}].eq({sr}[{i-1}])")
    lines.append(f"m.d.comb += {out}.eq({sr}[{n-1}])")
    return lines


@lowers("accumulator", simulation=True, reset_value=lambda node: get_param_value(node, "initialValue"))
def gen_accumulator(node, signal_map, nets, simulation_mode):
    """Lower a registered running sum with optional local reset and enable."""
    nid = node["id"]
    in_sig = _in(nid, _ip(node, 0), signal_map)
    out = _out(nid, _op(node, 0), nets)
    initial_value = int(get_param_value(node, "initialValue"))
    ports = node["data"].get("inputPorts", [])
    enable_port = next((port for port in ports if port.get("id") == "enable"), None)
    reset_port = next((port for port in ports if port.get("id") == "reset"), None)
    use_enable = bool(get_param_value(node, "useClockEnable")) and enable_port is not None
    use_local_reset = bool(get_param_value(node, "useLocalReset")) and reset_port is not None
    enable = _in(nid, enable_port["id"], signal_map) if enable_port else "0"
    local_reset = _in(nid, reset_port["id"], signal_map) if reset_port else "0"
    add_expr = f"{out} + {in_sig}"
    lines = []
    if simulation_mode:
        lines.append(f"self._state_sigs[\"{out}\"] = {out}")
    if use_local_reset:
        lines += [f"with m.If({local_reset}):", f"    m.d.sync += {out}.eq({initial_value})"]
        if use_enable:
            lines += [f"with m.Elif({enable}):", f"    m.d.sync += {out}.eq({add_expr})"]
        else:
            lines += ["with m.Else():", f"    m.d.sync += {out}.eq({add_expr})"]
    elif use_enable:
        lines += [f"with m.If({enable}):", f"    m.d.sync += {out}.eq({add_expr})"]
    else:
        lines.append(f"m.d.sync += {out}.eq({add_expr})")
    return lines


@lowers("fir", simulation=True)
def gen_fir(node, signal_map, nets, simulation_mode):
    """Capture convolution and history together; post-edge output is y[n]."""
    nid = node["id"]
    in_sig = _in(nid, _ip(node, 0), signal_map)
    out = _out(nid, _op(node, 0), nets)
    coefficients, coefficient_fraction, symmetric = resolve_fir_coefficients(node['data'].get('params', []))
    tap_count = len(coefficients)
    output = node["data"].get("outputPorts", [{}])[0]
    input_port = node["data"]["inputPorts"][0]
    if port_format(input_port).fraction != port_format(output).fraction:
        raise ValueError("FIR input and output fraction bits must match; use an explicit Quantize block")
    shape = amaranth_shape(input_port)
    initial_value = int(get_param_value(node, "initialValue"))
    ports = node["data"].get("inputPorts", [])
    enable_port = next((port for port in ports if port.get("id") == "enable"), None)
    reset_port = next((port for port in ports if port.get("id") == "reset"), None)
    use_enable = bool(get_param_value(node, "useClockEnable")) and enable_port is not None
    use_local_reset = bool(get_param_value(node, "useLocalReset")) and reset_port is not None
    if get_param_value(node, "useClockEnable") and enable_port is None:
        raise ValueError("FIR useClockEnable requires an enable port")
    if get_param_value(node, "useLocalReset") and reset_port is None:
        raise ValueError("FIR useLocalReset requires a reset port")
    enable = _in(nid, enable_port["id"], signal_map) if enable_port else "0"
    local_reset = _in(nid, reset_port["id"], signal_map) if reset_port else "0"
    # Preserve legacy real state identities; complex components need independent
    # history names or the second expansion overwrites the first session entries.
    component = node.get("_component", "")
    stem = sanitize_identifier(f"{nid}_fir_sr{component}")
    lines = [f"{stem} = [Signal({shape}, init={initial_value}, name=f\"{stem}_{{i}}\") for i in range({tap_count - 1})]"]
    if simulation_mode:
        lines.append(f'self._state_sigs["{out}"] = {out}')
        for i in range(tap_count - 1):
            lines.append(f"self._sigs[\"{stem}_{i}\"] = {stem}[{i}]")
            lines.append(f"self._state_sigs[\"{stem}_{i}\"] = {stem}[{i}]")
    samples = [in_sig] + [f'{stem}[{i}]' for i in range(tap_count - 1)]
    if symmetric:
        # Amaranth widens each pre-add by one bit before multiplication.
        terms = [f'(({samples[i]} + {samples[-1-i]}) * {coefficients[i]})'
                 for i in range(tap_count // 2)]
        if tap_count % 2:
            terms.append(f'({samples[tap_count // 2]} * {coefficients[tap_count // 2]})')
    else:
        terms = [f'({sample} * {coefficient})' for sample, coefficient in zip(samples, coefficients)]
    lines.append(f'# FIR taps={tap_count}, symmetric={symmetric}, coefficient_fraction={coefficient_fraction}; output floor/wrap')
    result_expr = f"(({' + '.join(terms)}) >> {coefficient_fraction})"
    def shift_lines(indent=""):
        result = [f"{indent}m.d.sync += {out}.eq({result_expr})",
                  f"{indent}m.d.sync += {stem}[0].eq({in_sig})"]
        result.extend(f"{indent}m.d.sync += {stem}[{i}].eq({stem}[{i-1}])" for i in range(1, tap_count - 1))
        return result
    if use_local_reset:
        lines.append(f"with m.If({local_reset}):")
        lines.append(f"    m.d.sync += {out}.eq(0)")
        lines.extend(f"    m.d.sync += {stem}[{i}].eq({initial_value})" for i in range(tap_count - 1))
        lines.append(f"with m.Elif({enable}):" if use_enable else "with m.Else():")
        lines.extend(shift_lines("    "))
    elif use_enable:
        lines.append(f"with m.If({enable}):")
        lines.extend(shift_lines("    "))
    else:
        lines.extend(shift_lines())
    return lines


@lowers("gain")
def gen_gain(node, signal_map, nets):
    nid = node["id"]
    gain = int(get_param_value(node, "gain"))
    return [f"m.d.comb += {_out(nid, _op(node,0), nets)}.eq({_in(nid, _ip(node,0), signal_map)} * {gain})"]


@lowers("negate")
def gen_negate(node, signal_map, nets):
    nid = node["id"]
    sig = _subscriptable(_in(nid, _ip(node, 0), signal_map))
    return [f"m.d.comb += {_out(nid, _op(node,0), nets)}.eq(-{sig})"]


def _magnitude(node, signal_map, nets):
    nid, form = node["id"], port_format(node["data"]["inputPorts"][0])
    lines = []
    for suffix in ([f"_{lane}" for lane in range(form.lanes)] if form.lanes > 1 else [""]):
        real, imag = (_in(nid, _ip(node, 0) + part + suffix, signal_map) for part in ("_re", "_im"))
        lines += magnitude_lines(sanitize_identifier(f"{nid}_mag{suffix}"), real, imag,
                                 _out(nid, _op(node, 0) + suffix, nets), form.width, form.signed)
    return lines


@lowers("abs", complex_form=_magnitude)
def gen_abs(node, signal_map, nets):
    nid = node["id"]
    sig = _subscriptable(_in(nid, _ip(node, 0), signal_map))
    out = _out(nid, _op(node, 0), nets)
    return [f"m.d.comb += {out}.eq(Mux({sig} < 0, -{sig}, {sig}))"]


@lowers("ground")
def gen_ground(node, signal_map, nets):
    nid = node["id"]
    return [f"m.d.comb += {_out(nid, _op(node,0), nets)}.eq(0)"]


@lowers("bit_slice")
def gen_bit_slice(node, signal_map, nets):
    nid = node["id"]
    lo = int(get_param_value(node, "lo"))
    hi = int(get_param_value(node, "hi"))
    hi = max(hi, lo)  # guard against inverted range
    sig = _subscriptable(_in(nid, _ip(node, 0), signal_map))
    out = _out(nid, _op(node, 0), nets)
    return [f"m.d.comb += {out}.eq({sig}[{lo}:{hi + 1}])"]


@lowers("bit_rotate")
def gen_bit_rotate(node, signal_map, nets):
    nid = node["id"]
    amount = int(get_param_value(node, "amount"))
    direction = str(get_param_value(node, "direction"))
    raw = _in(nid, _ip(node, 0), signal_map)
    sig = _subscriptable(raw)
    out = _out(nid, _op(node, 0), nets)
    w = port_format(node["data"]["outputPorts"][0]).width
    amount = amount % w
    if amount == 0:
        return [f"m.d.comb += {out}.eq({raw})"]
    # Cat(low, high) puts its first argument in the least significant bits.
    if direction == "right":
        # rotate right: bits [n-1:0] wrap around to the top, so the upper w-n bits move down
        return [f"m.d.comb += {out}.eq(Cat({sig}[{amount}:], {sig}[:{amount}]))"]
    else:
        # rotate left: the top n bits wrap around to the bottom, the lower w-n bits move up
        return [f"m.d.comb += {out}.eq(Cat({sig}[{w - amount}:], {sig}[:{w - amount}]))"]


@lowers("nco", simulation=True)
def gen_nco(node, signal_map, nets, simulation_mode):
    """
    Numerically Controlled Oscillator with quadrant symmetry.

    Parameters:
      accum_width  — phase accumulator bit width (default 32). Wraps naturally.
      lut_size     — log2 of the full-period table size (default 10 → 1024-pt full,
                     256-entry quarter-wave stored).  Must be >= 4.
      output_width — amplitude bit width of sin/cos outputs (default 16, signed).
                     LUT values span [-(2^(output_width-1)-1), +(2^(output_width-1)-1)].
      phase_trunc  — top accumulator bits to ignore (default 0). Each one doubles the output
                     frequency for the same phase increment.

    Architecture:
      - Quarter-wave LUT: depth = 2^(lut_size-2). Stores sin for [0, π/2).
        One ROM, two async read ports (straight + mirror address) → no extra memory.
      - Quadrant bits: top 2 of the lut_size MSBs of the (truncated) accumulator.
      - Addr bits: next (lut_size-2) bits → table address in [0, quarter_depth).
      - Mirror address = (quarter_depth-1) - addr → gives cos from sin table.
      - Quadrant decode (Q = quadrant_bits):
          Q0: sin=+raw,     cos=+mirror
          Q1: sin=+mirror,  cos=-raw
          Q2: sin=-raw,     cos=-mirror
          Q3: sin=-mirror,  cos=+raw
      - Outputs are signed output_width-bit values.
    """
    nid = node["id"]
    accum_w   = int(get_param_value(node, "accum_width"))
    lut_size  = int(get_param_value(node, "lut_size"))
    out_w     = int(get_param_value(node, "output_width"))
    trunc     = int(get_param_value(node, "phase_trunc"))

    # Derived geometry
    addr_bits    = lut_size - 2          # bits used as table index (within a quadrant)
    quarter_depth = 1 << addr_bits       # number of LUT entries (quarter wave)
    amp_max      = (1 << (out_w - 1)) - 1  # e.g. 32767 for 16-bit; avoids -2^(N-1) so negation exact

    # Phase slice: take lut_size bits starting from bit (accum_w - lut_size - trunc)
    # i.e. the accumulator MSBs above the truncated LSBs.
    phase_msb_hi  = accum_w - trunc          # exclusive upper bit index
    phase_msb_lo  = accum_w - trunc - lut_size  # inclusive lower bit index

    phase_inc = _in(nid, "phase_inc", signal_map)
    out_sin   = _out(nid, "sin", nets)
    out_cos   = _out(nid, "cos", nets)
    inst = sanitize_identifier(nid)

    lines = [
        f"import math as _math_{inst}",
        # Quarter-wave LUT, sampled mid-step so that reading it backwards gives exact quadrant symmetry
        f"_qwave_{inst} = [round(_math_{inst}.sin(_math_{inst}.pi / 2 * (i + 0.5) / {quarter_depth}) * {amp_max})"
        f" for i in range({quarter_depth})]",
        f"_sine_rom_{inst} = Memory(width={out_w}, depth={quarter_depth}, init=_qwave_{inst})",
        # Two async (combinatorial) read ports — straight addr and mirror addr
        f"m.submodules._sin_rd_{inst}  = _sin_rd_{inst}  = _sine_rom_{inst}.read_port(domain='comb')",
        f"m.submodules._sin_rdm_{inst} = _sin_rdm_{inst} = _sine_rom_{inst}.read_port(domain='comb')",
        # Phase accumulator (wraps naturally)
        f"_phase_{inst} = Signal({accum_w})",
        *([f"self._sigs[\"_phase_{inst}\"] = _phase_{inst}",
           f"self._state_sigs[\"_phase_{inst}\"] = _phase_{inst}"] if simulation_mode else []),
        f"m.d.sync += _phase_{inst}.eq(_phase_{inst} + {phase_inc})",
        # Extract quadrant (top 2 of lut_size bits) and table address (lower addr_bits)
        f"_quad_{inst}   = Signal(2)",
        f"_addr_{inst}   = Signal({addr_bits})",
        f"_mirror_{inst} = Signal({addr_bits})",
        f"m.d.comb += _quad_{inst}.eq(_phase_{inst}[{phase_msb_hi - 2} : {phase_msb_hi}])",
        f"m.d.comb += _addr_{inst}.eq(_phase_{inst}[{phase_msb_lo} : {phase_msb_hi - 2}])",
        f"m.d.comb += _mirror_{inst}.eq({quarter_depth - 1} - _addr_{inst})",
        # Drive ROM ports
        f"m.d.comb += _sin_rd_{inst}.addr.eq(_addr_{inst})",
        f"m.d.comb += _sin_rdm_{inst}.addr.eq(_mirror_{inst})",
        # Interpret ROM data as signed (LUT values are positive magnitudes)
        f"_raw_{inst}  = Signal(signed({out_w}))",
        f"_rawm_{inst} = Signal(signed({out_w}))",
        f"m.d.comb += _raw_{inst}.eq(_sin_rd_{inst}.data)",
        f"m.d.comb += _rawm_{inst}.eq(_sin_rdm_{inst}.data)",
        # Quadrant decode: reconstruct full sin and cos from quarter-wave
        f"with m.Switch(_quad_{inst}):",
        f"    with m.Case(0):  # 0 .. π/2",
        f"        m.d.comb += {out_sin}.eq(_raw_{inst})",
        f"        m.d.comb += {out_cos}.eq(_rawm_{inst})",
        f"    with m.Case(1):  # π/2 .. π",
        f"        m.d.comb += {out_sin}.eq(_rawm_{inst})",
        f"        m.d.comb += {out_cos}.eq(-_raw_{inst})",
        f"    with m.Case(2):  # π .. 3π/2",
        f"        m.d.comb += {out_sin}.eq(-_raw_{inst})",
        f"        m.d.comb += {out_cos}.eq(-_rawm_{inst})",
        f"    with m.Case(3):  # 3π/2 .. 2π",
        f"        m.d.comb += {out_sin}.eq(-_rawm_{inst})",
        f"        m.d.comb += {out_cos}.eq(_raw_{inst})",
    ]
    return lines


def _blackbox_files(node):
    content, language = get_param_value(node, "hdl_content"), get_param_value(node, "hdl_language")
    extension = {"systemverilog": ".sv", "vhdl": ".vhd", "amaranth": ".py"}.get(language, ".v")
    return [{"filename": f"{get_param_value(node, 'module_name')}{extension}", "content": content}] if content else []


@lowers("blackbox_instance", files=_blackbox_files)
def gen_blackbox(node, signal_map, nets):
    nid = node["id"]
    module_name = get_param_value(node, "module_name")
    if not isinstance(module_name, str) or not re.fullmatch(r"[a-zA-Z_][a-zA-Z_0-9$]*", module_name):
        raise ValueError(f"Invalid external HDL module name on {nid}")
    for port in node["data"].get("inputPorts", []) + node["data"].get("outputPorts", []):
        if not re.fullmatch(r"[a-zA-Z_0-9]+", port["id"]):
            raise ValueError(f"Invalid external HDL port identifier on {nid}")
    inst = sanitize_identifier(nid)

    params = []
    for port in node["data"].get("inputPorts", []):
        sig = _in(nid, port["id"], signal_map)
        params.append(f"    i_{port['id']}={sig}")
    for port in node["data"].get("outputPorts", []):
        sig = _out(nid, port["id"], nets)
        params.append(f"    o_{port['id']}={sig}")
    params += ["    i_clk=ClockSignal()", "    i_rst_n=~self.rst"]

    param_str = ",\n".join(params)
    lines = [
        f"{inst} = Instance(\"{module_name}\",",
        f"{param_str}",
        ")",
        f"m.submodules.{inst} = {inst}",
    ]
    return lines


@lowers("rom", "ram", "simpleDualRAM", "dualRAM", "trueDualRAM", whole=True, simulation=True)
def gen_memory(node, signal_map, nets, simulation_mode):
    """Lower a complete memory once, including its physical ports and simulation state."""
    L = []
    block_id = node["data"]["id"]
    if block_id == "trueDualRAM":
        instance = "_trueDualRAM_" + sanitize_identifier(node["id"])
        port = node["data"]["outputPorts"][0]
        storage_width, storage_signed = ram_storage_format(port)
        words = [int(word.strip()) for word in str(get_param_value(node, "words")).split(",")]
        words = resolve_ram_image(words, get_param_value(node, "depth"))
        L.extend([
            f"{instance} = _FlowTrueDualRAMKernel(width={storage_width}, words={words!r}, signed_data={storage_signed!r}, mode_a={get_param_value(node, 'modeA')!r}, mode_b={get_param_value(node, 'modeB')!r})",
            f"m.submodules.{instance} = {instance}",
            f"m.d.comb += [{instance}.enable.eq(1), {instance}.reset.eq(self.rst)]",
        ])
        for index, field in enumerate(("addr_a", "write_data_a", "addr_b", "write_data_b", "we_a", "we_b")):
            L.append(f"m.d.comb += {instance}.{field}.eq({_memory_input(node, index, signal_map)})")
        for index, field in enumerate(("data_a", "data_b", "collision")):
            L.extend(_memory_output(node, index, f'{instance}.{field}', nets))
        if simulation_mode:
            L.append(f"self._memories[{instance!r}] = {instance}.memory.data")
            L.append(f"self._fault_sigs[{node['id']!r}] = ({instance}.collision, {node['data'].get('name', node['id'])!r})")
            registers = [(f"read_{i}", f"{instance}.reads[{i}].data") for i in range(2)]
            registers += [(f"valid_{i}", f"{instance}.valids[{i}]") for i in range(2)]
            registers += [("collision", f"{instance}.collision")]
            for suffix, signal in registers:
                key = instance + "_" + suffix
                L.extend([f"self._sigs[{key!r}] = {signal}", f"self._state_sigs[{key!r}] = {signal}"])
        return L

    if block_id in {"rom", "ram", "simpleDualRAM", "dualRAM"}:
        writable = block_id != "rom"
        address = _in(node["id"], _ip(node, 0), signal_map)
        port = node["data"]["outputPorts"][0]
        storage_width, storage_signed = ram_storage_format(port)
        words = [int(word.strip()) for word in str(get_param_value(node, "words")).split(",")]
        if writable:
            words = resolve_ram_image(words, get_param_value(node, "depth"))
        instance = "_" + block_id + "_" + sanitize_identifier(node["id"])
        # A ROM read can be held by a clock enable (like a vendor block RAM's CE pin).
        enable_port = next((p for p in node["data"].get("inputPorts", []) if p.get("id") == "enable"), None)
        use_enable = block_id == "rom" and bool(get_param_value(node, "useClockEnable")) and enable_port is not None
        enable_expression = _in(node["id"], "enable", signal_map) if use_enable else "1"
        kernel = {"ram":"_FlowRAMKernel", "rom":"_FlowROMKernel", "simpleDualRAM":"_FlowSimpleDualRAMKernel", "dualRAM":"_FlowDualRAMKernel"}[block_id]
        options = f", mode={get_param_value(node, 'mode')!r}" if writable else ""
        if block_id == "dualRAM":
            options += f", writer_mode={get_param_value(node, 'writerMode')!r}"
        L.extend([
            f"{instance} = {kernel}(width={storage_width}, words={words!r}, signed_data={storage_signed!r}{options})",
            f"m.submodules.{instance} = {instance}",
            f"m.d.comb += [{instance}.addr.eq({address}), {instance}.enable.eq({enable_expression}), {instance}.reset.eq(self.rst)]",
        ])
        L.extend(_memory_output(node, 0, f'{instance}.data', nets))
        if block_id in {"simpleDualRAM", "dualRAM"}:
            L.append(f"m.d.comb += {instance}.read_addr.eq({_in(node['id'], _ip(node, 2), signal_map)})")
        if block_id == "dualRAM":
            L.extend(_memory_output(node, 1, f'{instance}.writer_data', nets))
        if writable:
            L.append(f"m.d.comb += [{instance}.write_data.eq({_memory_input(node, 1, signal_map)}), {instance}.write_enable.eq({_in(node['id'], 'we', signal_map)})]")
            if simulation_mode:
                L.append(f"self._memories[{instance!r}] = {instance}.memory.data")
        if simulation_mode:
            registers = [("read", f"{instance}.read.data"), ("valid", f"{instance}.valid")]
            if block_id == "dualRAM":
                registers += [("writer_read", f"{instance}.writer_read.data"), ("writer_valid", f"{instance}.writer_valid")]
            for suffix, signal in registers:
                key = instance + "_" + suffix
                L.extend([f"self._sigs[{key!r}] = {signal}", f"self._state_sigs[{key!r}] = {signal}"])
        return L

    raise ValueError(f"Unsupported memory {block_id!r}")


@lowers(*ROUTING_KINDS, whole=True)
def gen_routing(node, signal_map, nets):
    lines = []
    for output, source in routing_assignments(node):
        lines.append(f"m.d.comb += {_out(node['id'], output, nets)}.eq({_in(node['id'], source, signal_map)})")
    return lines


@lowers("assertion", whole=True, simulation=True)
def gen_assertion(node, signal_map, nets, simulation_mode):
    """An assertion watches the simulated design. Exported hardware contains no logic for it."""
    if not simulation_mode:
        return ["# Checked in simulation only"]
    lanes = [_in(node["id"], pin["handleId"], signal_map) for pin in expand_port(node["data"]["inputPorts"][0])]
    holds = " & ".join(f"({lane} != 0)" for lane in lanes)
    if get_param_value(node, "useClockEnable"):
        holds = f"({holds}) | ({_in(node['id'], 'enable', signal_map)} == 0)"
    # A local variable could take the name of a wire, so the signal has none.
    entry = f"self._assertions[{node['id']!r}]"
    return [f"{entry} = (Signal(), {node['data'].get('name', node['id'])!r}, {get_param_value(node, 'message')!r})",
            f"m.d.comb += {entry}[0].eq({holds})"]


@lowers("terminate")
def gen_terminate(node, signal_map, nets):
    return []
