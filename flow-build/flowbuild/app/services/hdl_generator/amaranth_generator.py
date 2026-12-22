"""
Generates an Amaranth HDL Python module from a TModuleConfig JSON dict.

The generated file:
  - Is a valid Python module defining an Elaboratable class
  - Can be run directly: `python my_module.py verilog|vhdl|rtlil`
  - Can be imported and simulated using amaranth.sim.Simulator
"""

import json

from .graph_utils import (
    natural_port_key,
    sanitize_identifier,
    subsystem_identifier,
    to_class_name,
    output_signal_name,
    physical_output_signal_name,
    readable_port_names,
    get_preferred_label,
    inport_signal_name,
    get_node_by_id,
    build_signal_map,
    topological_sort,
    get_param_value,
    amaranth_shape,
    expand_port,
    has_sequential_blocks,
)
from app.services.ir_schema import normalize_and_validate_ir
from app.services.signal_routing import ROUTING_KINDS, routing_assignments
from .memory_primitives import resolve_ram_image
from app.services.fir_configuration import resolve_fir_coefficients
from app.services.memory_format import ram_storage_format
from .magnitude import magnitude_lines


def _memory_input(node, index, signal_map):
    port = node['data']['inputPorts'][index]
    handle = _ip(node, index)
    if port.get('dataType') == 'complex':
        # Cat places its first argument in the low bits.
        return f"Cat({_in(node['id'], handle + '_im', signal_map)}, {_in(node['id'], handle + '_re', signal_map)})"
    return _in(node['id'], handle, signal_map)


def _memory_output(node, index, expression, edges):
    port = node['data']['outputPorts'][index]
    handle = _op(node, index)
    if port.get('dataType') == 'complex':
        width = port['widthValue']
        return [f"m.d.comb += {_out(node['id'], handle + '_re', edges)}.eq({expression}[{width}:{2*width}])",
                f"m.d.comb += {_out(node['id'], handle + '_im', edges)}.eq({expression}[:{width}])"]
    return [f"m.d.comb += {_out(node['id'], handle, edges)}.eq({expression})"]

_PORT_IDS = {"inPort", "outPort"}


def _subscriptable(sig: str) -> str:
    """Wrap bare integer literals so they can be subscripted in Amaranth.
    0[lo:hi] is invalid Python; Const(0)[lo:hi] is legal Amaranth.
    """
    try:
        int(sig)
        return f"Const({sig})"
    except ValueError:
        return sig


# ---------------------------------------------------------------------------
# Primitive block generators
# Each returns a list of code lines at 0-indent (caller adds base indent).
# Lines may themselves contain relative indentation for nested constructs.
# ---------------------------------------------------------------------------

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


def _out(node_id, port_id, edges=None):
    if edges:
        label = get_preferred_label(node_id, port_id, edges)
        if label:
            return label
        for edge in edges:
            if edge.get("source") != node_id:
                continue
            base_id = edge.get("sourceHandle", "")
            if port_id.startswith(f"{base_id}_"):
                base_label = get_preferred_label(node_id, base_id, edges)
                if base_label:
                    return f"{base_label}{port_id[len(base_id):]}"
        # For complex component handles (e.g. "dout_0_re"), try the base port ID
        # so that wire labels on complex edges still produce named signals.
        for comp in ("_re", "_im"):
            if port_id.endswith(comp):
                base_id = port_id[:-len(comp)]
                base_label = get_preferred_label(node_id, base_id, edges)
                if base_label:
                    return f"{base_label}{comp}"
    return output_signal_name(node_id, port_id)


def _out_c(node_id, base_port_id, comp, edges):
    """Signal name for one component (re/im) of a complex output port."""
    label = get_preferred_label(node_id, base_port_id, edges)
    base = label if label else output_signal_name(node_id, base_port_id)
    return f"{base}_{comp}"


def _has_complex_port(node):
    """True if any input or output port has dataType == 'complex'."""
    all_ports = node["data"].get("inputPorts", []) + node["data"].get("outputPorts", [])
    return any(p.get("dataType") == "complex" for p in all_ports)


def _port_fraction(port):
    """Fraction width of a port, from the canonical descriptor when present, else the legacy field."""
    scalar = port.get("signal", {}).get("type", {}).get("scalar", {})
    return int(scalar.get("fractionWidth", port.get("fractionBits", 0)) or 0)


def _binary_point_aligned(node, signal_map, left, right):
    """Operand expressions with binary points aligned to the larger fraction width.

    The arithmetic inference contract (``type_inference.infer_add``) defines addition and subtraction
    on values, so an operand with fewer fraction bits is shifted left. Adding raw integers instead
    silently computes the wrong value whenever fraction widths differ.
    """
    ports = node["data"].get("inputPorts", [])
    fractions = [_port_fraction(ports[i]) if len(ports) > i else 0 for i in (0, 1)]
    common = max(fractions)
    operands = []
    for source, fraction in zip((left, right), fractions):
        shift = common - fraction
        operands.append(f"({source} << {shift})" if shift else source)
    return operands


def gen_adder(node, signal_map, edges):
    nid = node["id"]
    a, b = _binary_point_aligned(node, signal_map, _in(nid, _ip(node,0), signal_map), _in(nid, _ip(node,1), signal_map))
    return [f"m.d.comb += {_out(nid, _op(node,0), edges)}.eq({a} + {b})"]


def gen_subtractor(node, signal_map, edges):
    nid = node["id"]
    a, b = _binary_point_aligned(node, signal_map, _in(nid, _ip(node,0), signal_map), _in(nid, _ip(node,1), signal_map))
    return [f"m.d.comb += {_out(nid, _op(node,0), edges)}.eq({a} - {b})"]


def gen_multiplier(node, signal_map, edges):
    nid = node["id"]
    return [f"m.d.comb += {_out(nid, _op(node,0), edges)}.eq({_in(nid, _ip(node,0), signal_map)} * {_in(nid, _ip(node,1), signal_map)})"]


def gen_complex_arithmetic(node, signal_map, edges, lane: int | None = None):
    """Lower scalar complex arithmetic as one operation, not two unrelated lanes."""
    nid = node["id"]
    block_id = node["data"]["id"]
    left_id, right_id, output_id = _ip(node, 0), _ip(node, 1), _op(node, 0)
    lane_suffix = f"_{lane}" if lane is not None else ""
    ar = _in(nid, f"{left_id}_re{lane_suffix}", signal_map)
    ai = _in(nid, f"{left_id}_im{lane_suffix}", signal_map)
    br = _in(nid, f"{right_id}_re{lane_suffix}", signal_map)
    bi = _in(nid, f"{right_id}_im{lane_suffix}", signal_map)
    out_re = _out(nid, f"{output_id}_re{lane_suffix}", edges)
    out_im = _out(nid, f"{output_id}_im{lane_suffix}", edges)

    if block_id in ("adder", "subtractor"):
        sign = "+" if block_id == "adder" else "-"
        real_a, real_b = _binary_point_aligned(node, signal_map, ar, br)
        imag_a, imag_b = _binary_point_aligned(node, signal_map, ai, bi)
        real_expr, imag_expr = f"{real_a} {sign} {real_b}", f"{imag_a} {sign} {imag_b}"
    elif block_id == "multiplier":
        real_expr = f"({ar} * {br}) - ({ai} * {bi})"
        imag_expr = f"({ar} * {bi}) + ({ai} * {br})"
    else:
        raise ValueError(f"Unsupported complex arithmetic block: {block_id}")

    return [
        f"m.d.comb += {out_re}.eq({real_expr})",
        f"m.d.comb += {out_im}.eq({imag_expr})",
    ]


def _scalar_binary_format(port):
    signal = port.get("signal", {})
    scalar = signal.get("type", {}).get("scalar", {})
    kind = scalar.get("kind")
    if kind not in {"integer", "fixed"}:
        raise ValueError(f"Quantize supports integer/fixed signals; received {kind!r}")
    return {
        "width": int(scalar["width"]),
        "signed": bool(scalar["signed"]),
        "fraction": int(scalar.get("fractionWidth", 0)),
    }


def _gen_quantize_component(node, signal_map, edges, input_handle, output_handle, tag):
    """Return lowering lines and the temporary overflow expression for one component/lane."""
    nid = node["id"]
    input_port = node["data"]["inputPorts"][0]
    output_port = node["data"]["outputPorts"][0]
    source_format = _scalar_binary_format(input_port)
    target_format = _scalar_binary_format(output_port)
    rounding = str(get_param_value(node, "rounding", "nearest_even"))
    overflow = str(get_param_value(node, "overflow", "saturate"))
    if rounding not in {"floor", "toward_zero", "half_up", "nearest_even"}:
        raise ValueError(f"Unsupported quantize rounding mode: {rounding!r}")
    if overflow not in {"wrap", "saturate"}:
        raise ValueError(f"Unsupported quantize overflow mode: {overflow!r}")

    source = _in(nid, input_handle, signal_map)
    output = _out(nid, output_handle, edges)
    fraction_delta = target_format["fraction"] - source_format["fraction"]
    calc_width = source_format["width"] + max(fraction_delta, 0) + 2
    stem = sanitize_identifier(f"{nid}_quantize_{tag}")
    source_temp = f"{stem}_source"
    magnitude = f"{stem}_magnitude"
    scaled = f"{stem}_scaled"
    overflowed = f"{stem}_overflowed"
    source_expr = (
        f"{_subscriptable(source)}.as_signed()"
        if source_format["signed"]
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

    modulus = 1 << target_format["width"]
    minimum = -(1 << (target_format["width"] - 1)) if target_format["signed"] else 0
    maximum = (1 << (target_format["width"] - 1)) - 1 if target_format["signed"] else modulus - 1
    lines += [
        f"m.d.comb += {scaled}.eq({scaled_expr})",
        f"m.d.comb += {overflowed}.eq(({scaled} < {minimum}) | ({scaled} > {maximum}))",
    ]
    if overflow == "saturate":
        lines.append(f"m.d.comb += {output}.eq(Mux({scaled} < {minimum}, {minimum}, Mux({scaled} > {maximum}, {maximum}, {scaled})))")
    else:
        lines.append(f"m.d.comb += {output}.eq({scaled})")
    return lines, overflowed


def gen_quantize(node, signal_map, edges):
    data = node["data"]
    input_port = data.get("inputPorts", [{}])[0]
    value_port = data.get("outputPorts", [{}])[0]
    overflow_port = data.get("outputPorts", [{}, {}])[1]
    complexity = input_port.get("dataType") == "complex"
    samples_per_cycle = int(input_port.get("parallelization", 1))
    lines = []
    for lane in range(samples_per_cycle):
        lane_suffix = f"_{lane}" if samples_per_cycle > 1 else ""
        component_overflows = []
        for component in (("re", "im") if complexity else (None,)):
            component_suffix = f"_{component}" if component else ""
            physical_suffix = component_suffix + lane_suffix
            component_lines, overflowed = _gen_quantize_component(
                node,
                signal_map,
                edges,
                f"{input_port['id']}{physical_suffix}",
                f"{value_port['id']}{physical_suffix}",
                f"{component or 'real'}{lane_suffix}",
            )
            lines.extend(component_lines)
            component_overflows.append(overflowed)
        overflow_handle = f"{overflow_port['id']}{lane_suffix}"
        lines.append(f"m.d.comb += {_out(node['id'], overflow_handle, edges)}.eq({' | '.join(component_overflows)})")
    return lines


def gen_bit_shift_left(node, signal_map, edges):
    nid = node["id"]
    has_port = any(p["id"] == "amount" for p in node["data"].get("inputPorts", []))
    amount = _in(nid, "amount", signal_map) if has_port else get_param_value(node, "amount", 1)
    return [f"m.d.comb += {_out(nid, _op(node,0), edges)}.eq({_in(nid, _ip(node,0), signal_map)} << {amount})"]


def gen_bit_shift_right(node, signal_map, edges):
    nid = node["id"]
    has_port = any(p["id"] == "amount" for p in node["data"].get("inputPorts", []))
    amount = _in(nid, "amount", signal_map) if has_port else get_param_value(node, "amount", 1)
    in_port = (node["data"].get("inputPorts") or [{}])[0]
    # An unsigned value has no sign bit to extend: an "arithmetic" shift of it is a logical shift.
    arithmetic = get_param_value(node, "arithmetic", False) and bool(in_port.get("signed", False))
    in_raw = _in(nid, _ip(node, 0), signal_map)
    if arithmetic:
        in_sig = _subscriptable(in_raw)
        expr = f"{in_sig}.as_signed() >> {amount}"
    else:
        expr = f"{_subscriptable(in_raw)}.as_unsigned() >> {amount}"
    return [f"m.d.comb += {_out(nid, _op(node,0), edges)}.eq({expr})"]


def gen_bit_concat(node, signal_map, edges):
    nid = node["id"]
    # Amaranth Cat(a, b) → a is LSBs, b is MSBs.
    # Input ports are MSB-first (Verilog convention), so reverse for Cat.
    ports = sorted(node["data"].get("inputPorts", []), key=natural_port_key)
    signals = [_in(nid, p["id"], signal_map) for p in reversed(ports)]
    return [f"m.d.comb += {_out(nid, _op(node,0), edges)}.eq(Cat({', '.join(signals)}))"]


def gen_logical_and(node, signal_map, edges):
    nid = node["id"]
    return [f"m.d.comb += {_out(nid, _op(node,0), edges)}.eq({_in(nid, _ip(node,0), signal_map)} & {_in(nid, _ip(node,1), signal_map)})"]


def gen_logical_or(node, signal_map, edges):
    nid = node["id"]
    return [f"m.d.comb += {_out(nid, _op(node,0), edges)}.eq({_in(nid, _ip(node,0), signal_map)} | {_in(nid, _ip(node,1), signal_map)})"]


def gen_logical_xor(node, signal_map, edges):
    nid = node["id"]
    return [f"m.d.comb += {_out(nid, _op(node,0), edges)}.eq({_in(nid, _ip(node,0), signal_map)} ^ {_in(nid, _ip(node,1), signal_map)})"]


COMPARE_OPERATORS = {"eq": "==", "ne": "!=", "lt": "<", "le": "<=", "gt": ">", "ge": ">="}


def gen_compare(node, signal_map, edges):
    """Numeric comparison of two real signals as values, not bit patterns.

    Signedness is honoured (an unsigned operand gains a zero sign bit) and operands with different
    fraction widths are aligned to the larger fraction first, so ``0.5`` equals ``0.5`` in any format.
    """
    nid = node["id"]
    operation = str(get_param_value(node, "operation", "eq"))
    if operation not in COMPARE_OPERATORS:
        raise ValueError(f"Unsupported compare operation: {operation!r}")
    ports = node["data"]["inputPorts"][:2]
    formats = [_scalar_binary_format(port) for port in ports]
    common_fraction = max(fmt["fraction"] for fmt in formats)
    operands = []
    for index, fmt in enumerate(formats):
        signal = _subscriptable(_in(nid, _ip(node, index), signal_map))
        value = f"{signal}.as_signed()" if fmt["signed"] else f"Cat({signal}, Const(0, 1)).as_signed()"
        shift = common_fraction - fmt["fraction"]
        operands.append(f"({value} << {shift})" if shift else f"({value})")
    return [f"m.d.comb += {_out(nid, _op(node, 0), edges)}.eq({operands[0]} {COMPARE_OPERATORS[operation]} {operands[1]})"]


def gen_logical_not(node, signal_map, edges):
    nid = node["id"]
    return [f"m.d.comb += {_out(nid, _op(node,0), edges)}.eq(~{_in(nid, _ip(node,0), signal_map)})"]


def gen_constant(node, signal_map, edges):
    nid = node["id"]
    value = get_param_value(node, "value", 0)
    ports = node["data"].get("outputPorts", [{}])
    w = ports[0].get("widthValue", 1) if ports else 1
    signed_flag = ports[0].get("signed", False) if ports else False
    shape = amaranth_shape(w, signed_flag)
    return [f"m.d.comb += {_out(nid, _op(node,0), edges)}.eq(Const({value}, {shape}))"]


def gen_mux2(node, signal_map, edges):
    nid = node["id"]
    # inputPorts: [sel, din_0/a, din_1/b]
    ip = node["data"].get("inputPorts", [])
    sel_id = ip[0]["id"] if ip else "sel"
    a_id   = ip[1]["id"] if len(ip) > 1 else "din_0"
    b_id   = ip[2]["id"] if len(ip) > 2 else "din_1"
    sel = _in(nid, sel_id, signal_map)
    a   = _in(nid, a_id, signal_map)
    b   = _in(nid, b_id, signal_map)
    return [f"m.d.comb += {_out(nid, _op(node,0), edges)}.eq(Mux({sel}, {a}, {b}))"]


def gen_mux_n(node, signal_map, edges):
    nid = node["id"]
    ip = node["data"].get("inputPorts", [])
    sel_id = ip[0]["id"] if ip else "sel"
    sel = _in(nid, sel_id, signal_map)
    out = _out(nid, _op(node, 0), edges)
    n = int(get_param_value(node, "numInputs", 2))
    data_ports = ip[1:n + 1]  # everything after sel
    lines = [f"with m.Switch({sel}):"]
    for i, port in enumerate(data_ports):
        d = _in(nid, port["id"], signal_map)
        lines += [f"    with m.Case({i}):", f"        m.d.comb += {out}.eq({d})"]
    lines += ["    with m.Default():", f"        m.d.comb += {out}.eq(0)"]
    return lines


def gen_demux2(node, signal_map, edges):
    nid = node["id"]
    ip = node["data"].get("inputPorts", [])
    sel_id = ip[0]["id"] if ip else "sel"
    in_id  = ip[1]["id"] if len(ip) > 1 else "din_0"
    sel = _in(nid, sel_id, signal_map)
    in_sig = _in(nid, in_id, signal_map)
    a = _out(nid, _op(node, 0), edges)
    b = _out(nid, _op(node, 1, "dout_1"), edges)
    return [
        f"m.d.comb += {a}.eq(Mux({sel}, 0, {in_sig}))",
        f"m.d.comb += {b}.eq(Mux({sel}, {in_sig}, 0))",
    ]


def gen_multiport_switch(node, signal_map, edges):
    return gen_mux_n(node, signal_map, edges)  # same structure


def gen_delay(node, signal_map, edges, simulation_mode=False):
    nid = node["id"]
    in_sig = _in(nid, _ip(node, 0), signal_map)
    out = _out(nid, _op(node, 0), edges)
    n = int(get_param_value(node, "delay", 1))
    ports = node["data"].get("outputPorts", [{}])
    port = ports[0] if ports else {}
    w = port.get("widthValue", 1)
    signed_flag = port.get("signed", False)
    shape = amaranth_shape(w, signed_flag)
    initial_value = int(get_param_value(node, "initialValue", 0))
    use_enable = bool(get_param_value(node, "useClockEnable", False))
    use_local_reset = bool(get_param_value(node, "useLocalReset", False))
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


def gen_accumulator(node, signal_map, edges, simulation_mode=False):
    """Lower a registered running sum with optional local reset and enable."""
    nid = node["id"]
    in_sig = _in(nid, _ip(node, 0), signal_map)
    out = _out(nid, _op(node, 0), edges)
    initial_value = int(get_param_value(node, "initialValue", 0))
    ports = node["data"].get("inputPorts", [])
    enable_port = next((port for port in ports if port.get("id") == "enable"), None)
    reset_port = next((port for port in ports if port.get("id") == "reset"), None)
    use_enable = bool(get_param_value(node, "useClockEnable", False)) and enable_port is not None
    use_local_reset = bool(get_param_value(node, "useLocalReset", False)) and reset_port is not None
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


def gen_fir(node, signal_map, edges, simulation_mode=False):
    """Capture convolution and history together; post-edge output is y[n]."""
    nid = node["id"]
    in_sig = _in(nid, _ip(node, 0), signal_map)
    out = _out(nid, _op(node, 0), edges)
    coefficients, coefficient_fraction, symmetric = resolve_fir_coefficients(node['data'].get('params', []))
    tap_count = len(coefficients)
    output = node["data"].get("outputPorts", [{}])[0]
    input_port = node["data"]["inputPorts"][0]
    if input_port.get("fractionBits", 0) != output.get("fractionBits", 0):
        raise ValueError("FIR input/output fractionBits must match; use an explicit Quantize block")
    shape = amaranth_shape(input_port.get("widthValue", 1), input_port.get("signed", False))
    initial_value = int(get_param_value(node, "initialValue", 0))
    ports = node["data"].get("inputPorts", [])
    enable_port = next((port for port in ports if port.get("id") == "enable"), None)
    reset_port = next((port for port in ports if port.get("id") == "reset"), None)
    use_enable = bool(get_param_value(node, "useClockEnable", False)) and enable_port is not None
    use_local_reset = bool(get_param_value(node, "useLocalReset", False)) and reset_port is not None
    if get_param_value(node, "useClockEnable", False) and enable_port is None:
        raise ValueError("FIR useClockEnable requires an enable port")
    if get_param_value(node, "useLocalReset", False) and reset_port is None:
        raise ValueError("FIR useLocalReset requires a reset port")
    enable = _in(nid, enable_port["id"], signal_map) if enable_port else "0"
    local_reset = _in(nid, reset_port["id"], signal_map) if reset_port else "0"
    # Preserve legacy real state identities; complex components need independent
    # history names or the second expansion overwrites the first session entries.
    component = node.get("_fir_component", "")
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


def gen_gain(node, signal_map, edges):
    nid = node["id"]
    gain = int(get_param_value(node, "gain", 1))
    return [f"m.d.comb += {_out(nid, _op(node,0), edges)}.eq({_in(nid, _ip(node,0), signal_map)} * {gain})"]


def gen_negate(node, signal_map, edges):
    nid = node["id"]
    sig = _subscriptable(_in(nid, _ip(node, 0), signal_map))
    return [f"m.d.comb += {_out(nid, _op(node,0), edges)}.eq(-({sig}.as_signed()))"]


def gen_abs(node, signal_map, edges):
    nid = node["id"]
    sig = _subscriptable(_in(nid, _ip(node, 0), signal_map))
    out = _out(nid, _op(node, 0), edges)
    return [f"m.d.comb += {out}.eq(Mux({sig}.as_signed()[-1], (-{sig}.as_signed()), {sig}))"]


def gen_ground(node, signal_map, edges):
    nid = node["id"]
    return [f"m.d.comb += {_out(nid, _op(node,0), edges)}.eq(0)"]


def gen_bit_slice(node, signal_map, edges):
    nid = node["id"]
    lo = int(get_param_value(node, "lo", 0))
    hi = int(get_param_value(node, "hi", 7))
    hi = max(hi, lo)  # guard against inverted range
    sig = _subscriptable(_in(nid, _ip(node, 0), signal_map))
    out = _out(nid, _op(node, 0), edges)
    return [f"m.d.comb += {out}.eq({sig}[{lo}:{hi + 1}])"]


def gen_bit_rotate(node, signal_map, edges):
    nid = node["id"]
    amount = int(get_param_value(node, "amount", 1))
    direction = str(get_param_value(node, "direction", "left"))
    raw = _in(nid, _ip(node, 0), signal_map)
    sig = _subscriptable(raw)
    out = _out(nid, _op(node, 0), edges)
    ports = node["data"].get("outputPorts", [{}])
    w = int(ports[0].get("widthValue", 16)) if ports else 16
    amount = amount % w if w > 0 else 0
    if amount == 0:
        return [f"m.d.comb += {out}.eq({raw})"]
    # Cat(low, high) puts its first argument in the least significant bits.
    if direction == "right":
        # rotate right: bits [n-1:0] wrap around to the top, so the upper w-n bits move down
        return [f"m.d.comb += {out}.eq(Cat({sig}[{amount}:], {sig}[:{amount}]))"]
    else:
        # rotate left: the top n bits wrap around to the bottom, the lower w-n bits move up
        return [f"m.d.comb += {out}.eq(Cat({sig}[{w - amount}:], {sig}[:{w - amount}]))"]


def gen_fft(node, signal_map, edges):
    nid = node["id"]
    n_points = int(get_param_value(node, "N", 64))
    inverse = get_param_value(node, "inverse", False)
    # FFT is typically complex in/out
    in_re = _in(nid, "din_0_re", signal_map)
    in_im = _in(nid, "din_0_im", signal_map)
    out_re = _out(nid, "dout_0_re", edges)
    out_im = _out(nid, "dout_0_im", edges)

    # Simplified structural FFT placeholder for v1
    # In a real system, this would instantiate a highly optimized vendor IP or a library module
    lines = [
        f"# FFT N={n_points} inverse={inverse}",
        f"m.d.comb += {out_re}.eq({in_re})  # FFT logic pass-through for v0.5",
        f"m.d.comb += {out_im}.eq({in_im})",
    ]
    return lines


def gen_cordic(node, signal_map, edges):
    nid = node["id"]
    x_in = _in(nid, "x_in", signal_map)
    y_in = _in(nid, "y_in", signal_map)
    z_in = _in(nid, "phase_in", signal_map)
    x_out = _out(nid, "x_out", edges)
    y_out = _out(nid, "y_out", edges)
    z_out = _out(nid, "phase_out", edges)
    # CORDIC pass-through for v0.5 — full iterative implementation planned
    return [
        f"m.d.comb += {x_out}.eq({x_in})",
        f"m.d.comb += {y_out}.eq({y_in})",
        f"m.d.comb += {z_out}.eq({z_in})",
    ]


def gen_nco(node, signal_map, edges, simulation_mode=False):
    """
    Numerically Controlled Oscillator with quadrant symmetry.

    Parameters:
      accum_width  — phase accumulator bit width (default 32). Wraps naturally.
      lut_size     — log2 of the full-period table size (default 10 → 1024-pt full,
                     256-entry quarter-wave stored).  Must be >= 4.
      output_width — amplitude bit width of sin/cos outputs (default 16, signed).
                     LUT values span [-(2^(output_width-1)-1), +(2^(output_width-1)-1)].
      phase_trunc  — additional LSBs to drop from the accumulator before the LUT
                     (phase dithering guard bits). Default 0. With phase_trunc=T the
                     effective LUT address uses bits
                     [accum_w-1 : accum_w-lut_size] of (phase >> T), which is the same
                     as bits [accum_w-1+T : accum_w-lut_size+T] — i.e. you can widen
                     the accumulator by T bits and use the same lut_size.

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
    accum_w   = int(get_param_value(node, "accum_width",  32))
    lut_size  = int(get_param_value(node, "lut_size",     10))
    out_w     = int(get_param_value(node, "output_width", 16))
    trunc     = int(get_param_value(node, "phase_trunc",   0))

    # Derived geometry
    addr_bits    = lut_size - 2          # bits used as table index (within a quadrant)
    quarter_depth = 1 << addr_bits       # number of LUT entries (quarter wave)
    amp_max      = (1 << (out_w - 1)) - 1  # e.g. 32767 for 16-bit; avoids -2^(N-1) so negation exact

    # Phase slice: take lut_size bits starting from bit (accum_w - lut_size - trunc)
    # i.e. the accumulator MSBs above the truncated LSBs.
    phase_msb_hi  = accum_w - trunc          # exclusive upper bit index
    phase_msb_lo  = accum_w - trunc - lut_size  # inclusive lower bit index

    phase_inc = _in(nid, "phase_inc", signal_map)
    out_sin   = _out(nid, "sin", edges)
    out_cos   = _out(nid, "cos", edges)
    inst = sanitize_identifier(nid)

    lines = [
        f"import math as _math_{inst}",
        # Quarter-wave LUT: sin([0, π/2)) mapped to signed out_w-bit integers
        f"_qwave_{inst} = [round(_math_{inst}.sin(_math_{inst}.pi / 2 * i / {quarter_depth}) * {amp_max})"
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


def gen_blackbox(node, signal_map, edges):
    nid = node["id"]
    module_name = get_param_value(node, "module_name", f"blackbox_{sanitize_identifier(nid)}")
    hdl_content = get_param_value(node, "hdl_content", "")
    inst = sanitize_identifier(nid)

    params = []
    for port in node["data"].get("inputPorts", []):
        sig = _in(nid, port["id"], signal_map)
        params.append(f"    i_{port['id']}={sig}")
    for port in node["data"].get("outputPorts", []):
        sig = _out(nid, port["id"], edges)
        params.append(f"    o_{port['id']}={sig}")
    params += ["    i_clk=ClockSignal()", "    i_rst_n=~ResetSignal()"]

    param_str = ",\n".join(params)
    lines = [
        f"{inst} = Instance(\"{module_name}\",",
        f"{param_str}",
        ")",
        f"m.submodules.{inst} = {inst}",
    ]
    extra_files = []
    if hdl_content:
        ext = {"systemverilog": ".sv", "vhdl": ".vhd", "amaranth": ".py"}.get(
            get_param_value(node, "hdl_language", "verilog"), ".v"
        )
        extra_files.append({"filename": f"{module_name}{ext}", "content": hdl_content})
    return lines, extra_files


def _patch_signal_map_for_submodules(signal_map: dict, nodes: list, edges: list) -> dict:
    """
    After build_signal_map(), entries whose source is a submodule node contain
    bare local-variable names like 'sub_001_out_0' that are never declared.

    Replace them with 'inst.attr' expressions so downstream nodes reference the
    submodule instance attribute directly — e.g. 'sub_001.sum_out'.

    Expand components and lanes exactly as for ordinary graph connections.

    This does not change entries whose source is a regular (non-submodule) node.
    """
    patched = dict(signal_map)

    for src_node in nodes:
        if not _is_submodule_node(src_node):
            continue

        nid = src_node["id"]
        inst = subsystem_identifier(nid)
        inner_graph = src_node["data"].get("graph", {})
        inner_nodes = inner_graph.get("nodes", [])
        inner_edges = inner_graph.get("edges", [])

        out_ports = src_node["data"].get("outputPorts", [])
        out_attrs = _inner_output_signal_names(inner_nodes, inner_edges, out_ports)

        physical_ports = [(port, expanded["handleId"])
                          for port in out_ports for expanded in expand_port(port)]
        if len(physical_ports) != len(out_attrs):
            raise ValueError(f"Subsystem {nid}: output boundary physical port count mismatch")
        attributes = {handle: attr for (_, handle), attr in zip(physical_ports, out_attrs)}
        for edge in edges:
            if edge["source"] != nid:
                continue
            source_port = next((port for port in out_ports if port["id"] == edge["sourceHandle"]), None)
            target_node = get_node_by_id(nodes, edge["target"])
            target_port = next((port for port in (target_node or {}).get("data", {}).get("inputPorts", [])
                                if port["id"] == edge["targetHandle"]), None)
            sources = expand_port(source_port) if source_port else [{"handleId": edge["sourceHandle"]}]
            targets = expand_port(target_port) if target_port else [{"handleId": edge["targetHandle"]}]
            for source, target in zip(sources, targets):
                attr = attributes[source["handleId"]]
                patched[(edge["target"], target["handleId"])] = f"{inst}.{attr}"

    return patched


def _is_submodule_node(node: dict) -> bool:
    """
    Returns True if this node represents a hierarchical submodule
    (i.e. it has an embedded graph in node["data"]["graph"]).
    This covers both old-style 'module' block IDs and subsystem_* IDs.
    """
    return bool(node["data"].get("graph"))


def _node_class_name(node: dict) -> str:
    """
    Compiler-assigned class name derived from the complete instance path.
    """
    return node["_hdl_class_name"]


def _submodule_config_from_node(node: dict) -> dict:
    """
    Reconstruct a minimal module_config dict from a submodule node's data,
    suitable for passing to _generate_single_class().
    """
    data = node["data"]
    return {
        "name": data.get("name", f"Sub_{sanitize_identifier(node['id'])}"),
        "graph": data["graph"],
    }


def _boundary_ports(inner_nodes: list, outer_ports: list, collection: str):
    """Resolve validated persistent references in outer-port order."""
    nodes = {node["id"]: node for node in inner_nodes}
    for outer in outer_ports:
        ref = outer["boundaryRef"]
        node = nodes[ref["nodeId"]]
        port = next(port for port in node["data"][collection] if port["id"] == ref["portId"])
        yield node, port


def _inner_input_signal_names(inner_nodes: list, inner_edges: list, outer_ports: list) -> list[str]:
    """
    Returns, in order, the attribute names of all input port signals declared
    by the generated inner class — one entry per expanded physical handle.

    Mirrors the __init__ inPort loop in _generate_single_class():
      inPort nodes → inport_signal_name(node, port, handle_id, edges)
    """
    names = []
    for node, port in _boundary_ports(inner_nodes, outer_ports, "outputPorts"):
        for expanded in expand_port(port):
            names.append(inport_signal_name(node, port, expanded["handleId"], inner_edges))
    return names


def _inner_output_signal_names(inner_nodes: list, inner_edges: list, outer_ports: list) -> list[str]:
    """
    Returns, in order, the attribute names of all output port signals declared
    by the generated inner class.

    Mirrors the __init__ outPort loop in _generate_single_class():
      outPort nodes → sanitize_identifier(node["data"]["name"]) + suffix
    """
    names = []
    for node, port in _boundary_ports(inner_nodes, outer_ports, "inputPorts"):
        node_name = sanitize_identifier(node["data"].get("name", node["id"]))
        for expanded in expand_port(port):
            handle_id = expanded["handleId"]
            suffix = handle_id[len(port["id"]):] if handle_id != port["id"] else ""
            names.append(node_name + suffix)
    return names


def gen_submodule(node, signal_map, edges, simulation_mode: bool = False):
    """
    Hierarchical module block.  The inner class was already emitted by the
    recursive collect pass; here we instantiate and wire its inputs.

    Output wiring is NOT emitted here — the signal_map was patched by
    _patch_signal_map_for_submodules() so that downstream nodes already
    reference inst.attr directly.  Emitting extra assignments would be redundant
    and would reference undeclared local variables.

    Port attribute names on the inner class are resolved via
    _inner_port_signal_name() to match what _generate_single_class() generates.

    In simulation_mode, the submodule's _sigs are merged into self._sigs with a
    "<inst_name>." prefix so the top-level sim captures all inner signals.
    """
    nid = node["id"]
    sub_name = _node_class_name(node)
    inst = subsystem_identifier(nid)

    inner_graph = node["data"].get("graph", {})
    inner_nodes = inner_graph.get("nodes", [])
    inner_edges = inner_graph.get("edges", [])

    in_attrs = _inner_input_signal_names(inner_nodes, inner_edges, node["data"].get("inputPorts", []))
    sequential = has_sequential_blocks(inner_nodes)
    constructor = "create_domain=False" if sequential else ""
    lines = [f"{inst} = {sub_name}({constructor})", f"m.submodules.{inst} = {inst}"]
    if sequential:
        lines.append(f"m.d.comb += {inst}.rst.eq(self.rst)")

    handles = [expanded["handleId"] for port in node["data"].get("inputPorts", [])
               for expanded in expand_port(port)]
    if len(handles) != len(in_attrs):
        raise ValueError(f"Subsystem {nid}: input boundary physical port count mismatch")
    for handle, attr in zip(handles, in_attrs):
        sig = _in(nid, handle, signal_map)
        lines.append(f"m.d.comb += {inst}.{attr}.eq({sig})")

    if simulation_mode:
        # Register child instance for late _sigs merge after Amaranth elaborates it.
        lines.append(f'self._sub_sigs.append(({repr(inst + ".")}, {inst}))')
        lines.append(f'{inst}._graph_node_id = {nid!r}')

    return lines, []


GENERATORS = {
    "rom": lambda n, sm, es: ([], []),  # Dedicated memory lowering, before component expansion.
    "ram": lambda n, sm, es: ([], []),
    "simpleDualRAM": lambda n, sm, es: ([], []),
    "dualRAM": lambda n, sm, es: ([], []),
    "trueDualRAM": lambda n, sm, es: ([], []),
    **{kind: None for kind in ROUTING_KINDS},  # Dedicated logical wiring path below.
    # Arithmetic
    "adder": lambda n, sm, es: (gen_adder(n, sm, es), []),
    "subtractor": lambda n, sm, es: (gen_subtractor(n, sm, es), []),
    "multiplier": lambda n, sm, es: (gen_multiplier(n, sm, es), []),
    "gain": lambda n, sm, es: (gen_gain(n, sm, es), []),
    "negate": lambda n, sm, es: (gen_negate(n, sm, es), []),
    "abs": lambda n, sm, es: (gen_abs(n, sm, es), []),
    "quantize": lambda n, sm, es: (gen_quantize(n, sm, es), []),
    # Bit operations
    "bitShiftLeft": lambda n, sm, es: (gen_bit_shift_left(n, sm, es), []),
    "bitShiftRight": lambda n, sm, es: (gen_bit_shift_right(n, sm, es), []),
    "bitConcat": lambda n, sm, es: (gen_bit_concat(n, sm, es), []),
    "bitSlice": lambda n, sm, es: (gen_bit_slice(n, sm, es), []),
    "bitRotate": lambda n, sm, es: (gen_bit_rotate(n, sm, es), []),
    # Logic
    "logicalAnd": lambda n, sm, es: (gen_logical_and(n, sm, es), []),
    "logicalOr": lambda n, sm, es: (gen_logical_or(n, sm, es), []),
    "logicalXor": lambda n, sm, es: (gen_logical_xor(n, sm, es), []),
    "compare": lambda n, sm, es: (gen_compare(n, sm, es), []),
    "logicalNot": lambda n, sm, es: (gen_logical_not(n, sm, es), []),
    # Sources / Sinks
    "constant": lambda n, sm, es: (gen_constant(n, sm, es), []),
    "ground": lambda n, sm, es: (gen_ground(n, sm, es), []),
    "terminate": lambda n, sm, es: ([], []),  # sink — absorbs signal, no HDL output
    # Routing
    "mux2": lambda n, sm, es: (gen_mux2(n, sm, es), []),
    "muxN": lambda n, sm, es: (gen_mux_n(n, sm, es), []),
    "demux2": lambda n, sm, es: (gen_demux2(n, sm, es), []),
    "multiportSwitch": lambda n, sm, es: (gen_multiport_switch(n, sm, es), []),
    # Sequential
    "delay": lambda n, sm, es: (gen_delay(n, sm, es), []),  # simulation_mode injected below
    "accumulator": lambda n, sm, es: (gen_accumulator(n, sm, es), []),
    "fir": lambda n, sm, es: (gen_fir(n, sm, es), []),
    # DSP
    "fft": lambda n, sm, es: (gen_fft(n, sm, es), []),
    "cordic": lambda n, sm, es: (gen_cordic(n, sm, es), []),
    "nco": lambda n, sm, es: (gen_nco(n, sm, es), []),
    # Custom
    "blackbox": gen_blackbox,
    "module": gen_submodule,  # legacy ID kept for backward-compat
}


# ---------------------------------------------------------------------------
# Submodule class collection (depth-first, deduplication by class name)
# ---------------------------------------------------------------------------

def _collect_submodule_classes(
    nodes: list,
    simulation_mode: bool,
    class_registry: dict,         # class_name -> source_lines (ordered insertion)
    extra_files_out: list,
) -> None:
    """
    Walk all nodes depth-first.  For every node that has an embedded graph
    (i.e. is a submodule), recursively generate its class and prepend it to
    class_registry so that dependencies are always defined before their users.

    class_registry is an ordered dict mapping class_name -> list[str] of lines.
    It accumulates across recursive calls; duplicate class names are skipped.
    """
    for node in nodes:
        if not _is_submodule_node(node):
            continue

        sub_config = _submodule_config_from_node(node)
        sub_class_name = _node_class_name(node)  # unique per node — avoids collision on same display name

        if sub_class_name in class_registry:
            continue  # already generated (same node id seen twice — shouldn't happen)

        # Recurse into children first (depth-first)
        inner_nodes = sub_config["graph"].get("nodes", [])
        _collect_submodule_classes(inner_nodes, simulation_mode, class_registry, extra_files_out)

        # Generate this submodule's class body using the unique class name
        class_lines, sub_extra = _generate_single_class(sub_config, simulation_mode, class_name_override=sub_class_name)
        class_registry[sub_class_name] = class_lines
        extra_files_out.extend(sub_extra)


# ---------------------------------------------------------------------------
# Single-class generator (the original generate_amaranth logic, extracted)
# ---------------------------------------------------------------------------

def _generate_single_class(
    module_config: dict,
    simulation_mode: bool,
    class_name_override: str | None = None,
) -> tuple[list[str], list[dict]]:
    """
    Generates the lines for one Amaranth Elaboratable class from module_config.
    Returns (lines: list[str], extra_files: list[dict]).
    Does NOT emit imports or the __main__ block — those belong only in the
    top-level output file.
    class_name_override lets callers (e.g. _collect_submodule_classes) supply a
    pre-computed unique class name instead of deriving it from the display name.
    """
    nodes = module_config["graph"]["nodes"]
    edges = module_config["graph"]["edges"]
    raw_name = module_config.get("name", "flow_module")
    class_name = class_name_override or (to_class_name(raw_name) or "FlowModule")
    is_sequential_class = has_sequential_blocks(nodes)

    signal_map = build_signal_map(nodes, edges)
    signal_map = _patch_signal_map_for_submodules(signal_map, nodes, edges)
    readable_names = readable_port_names(nodes, edges)

    in_port_nodes = [n for n in nodes if n["data"]["id"] == "inPort"]
    out_port_nodes = [n for n in nodes if n["data"]["id"] == "outPort"]

    sorted_ids = topological_sort(nodes, edges)
    internal_sorted = [
        get_node_by_id(nodes, nid)
        for nid in sorted_ids
        if nid not in {n["id"] for n in in_port_nodes + out_port_nodes}
    ]
    internal_sorted = [n for n in internal_sorted if n is not None]

    extra_files: list[dict] = []
    L = []  # output lines

    # -----------------------------------------------------------------------
    # Class header + __init__
    # -----------------------------------------------------------------------
    L += [
        f"class {class_name}(Elaboratable):",
        "    def __init__(self, *, create_domain=True):",
    ]

    if simulation_mode:
        L.append("        self._sigs = {}")
        L.append("        self._state_sigs = {}")
        L.append("        self._memories = {}")
        L.append("        self._fault_sigs = {}")
    if is_sequential_class:
        L.append('        self._create_domain = create_domain')
        L.append('        self.rst = Signal(name="rst")')
        if simulation_mode:
            L.append('        self._sigs["rst"] = self.rst')

    def origin(node):
        # Only export needs provenance. Use IDs so duplicate display names are safe.
        return "        # flow-origin " + json.dumps(node["_flow_path"], ensure_ascii=True)

    # __init__: declare input port signals
    if in_port_nodes:
        L.append("        # Inputs")
    for node in in_port_nodes:
        if not simulation_mode:
            L.append(origin(node))
        for port in node["data"].get("outputPorts", []):
            for expanded in expand_port(port):
                handle_id = expanded["handleId"]
                sig = inport_signal_name(node, port, handle_id, edges)
                shape = amaranth_shape(port.get("widthValue", 1), port.get("signed", False))
                L.append(f'        self.{sig} = Signal({shape}, name="{sig}")')

    # __init__: declare output port signals
    if out_port_nodes:
        L.append("        # Outputs")
    for node in out_port_nodes:
        if not simulation_mode:
            L.append(origin(node))
        node_name = sanitize_identifier(node["data"].get("name", node["id"]))
        for port in node["data"].get("inputPorts", []):
            for expanded in expand_port(port):
                handle_id = expanded["handleId"]
                # Resolve type from graph connectivity, never emitted display names.
                incoming = next((edge for edge in edges
                    if edge["target"] == node["id"]
                    and edge.get("targetHandle") in {port["id"], handle_id}), None)
                source = get_node_by_id(nodes, incoming["source"]) if incoming else None
                drv_port = next((candidate for candidate in source["data"].get("outputPorts", [])
                    if incoming.get("sourceHandle") in {candidate["id"], *(
                        item["handleId"] for item in expand_port(candidate))}), port) if source else port
                w = drv_port.get("widthValue", 1)
                signed_flag = drv_port.get("signed", False)
                shape = amaranth_shape(w, signed_flag)
                suffix = handle_id[len(port["id"]):] if handle_id != port["id"] else ""
                out_sig = node_name + suffix
                L.append(f'        self.{out_sig} = Signal({shape}, name="{out_sig}")')
                if simulation_mode:
                    L.append(f'        self._sigs["{out_sig}"] = self.{out_sig}')

    if not simulation_mode:
        L.append("        # flow-origin []")
    # ports() helper
    all_port_attrs = []
    for node in in_port_nodes:
        for port in node["data"].get("outputPorts", []):
            for expanded in expand_port(port):
                handle_id = expanded["handleId"]
                port_name = inport_signal_name(node, port, handle_id, edges)
                all_port_attrs.append(f"self.{port_name}")
    for node in out_port_nodes:
        node_name = sanitize_identifier(node["data"].get("name", node["id"]))
        for port in node["data"].get("inputPorts", []):
            for expanded in expand_port(port):
                handle_id = expanded["handleId"]
                suffix = handle_id[len(port["id"]):] if handle_id != port["id"] else ""
                all_port_attrs.append(f"self.{node_name + suffix}")
    if is_sequential_class:
        all_port_attrs.append('ClockSignal("sync")')
        all_port_attrs.append("self.rst")

    if simulation_mode:
        L.append("        # Expose all port signals for simulation")
        L.append("        self._sigs.update({n: s for n, s in vars(self).items() if isinstance(s, Signal)})")
        L.append("        self._sub_sigs = []  # list of (prefix, child_inst) for late merge after elaboration")

    L += [
        "",
        "    def ports(self):",
        f"        return [{', '.join(all_port_attrs)}]",
        "",
        "    def elaborate(self, platform):",
        "        m = Module()",
        "",
    ]
    if is_sequential_class:
        L += [
            "        # Reset is an explicit port; suppress the domain's implicit reset port",
            "        if self._create_domain:",
            "            m.domains.sync = ClockDomain(\"sync\", reset_less=True)",
            "",
        ]
    # elaborate: declare internal signals
    internal_decls = []
    for node in internal_sorted:
        if not simulation_mode:
            internal_decls.append(origin(node))
        # Skip submodule nodes — they don't have local output signals declared here;
        # their outputs are accessed via instance attributes after elaboration.
        if _is_submodule_node(node):
            continue
        for port in node["data"].get("outputPorts", []):
            for expanded in expand_port(port):
                handle_id = expanded["handleId"]
                sig = physical_output_signal_name(node["id"], port, handle_id, edges)
                shape = amaranth_shape(port.get("widthValue", 1), port.get("signed", False))
                reset_value = (
                    int(get_param_value(node, "initialValue", 0))
                    if node["data"].get("id") == "accumulator"
                    or (node["data"].get("id") == "delay" and int(get_param_value(node, "delay", 1)) == 1)
                    else 0
                )
                alias = readable_names[(node["id"], "output", handle_id)]
                hdl_name = sig if get_preferred_label(node["id"], port["id"], edges) else alias
                internal_decls.append(f"        {sig} = Signal({shape}, init={reset_value}, name={hdl_name!r})")
                if simulation_mode:
                    internal_decls.append(f"        self._sigs[\"{sig}\"] = {sig}")
                    internal_decls.append(f"        self._sigs[{alias!r}] = {sig}")
    if internal_decls:
        L.append("        # Internal signals")
        L.extend(internal_decls)
        L.append("")

    # elaborate: logic in topological order
    for node in internal_sorted:
        if not simulation_mode:
            L.append(origin(node))
        block_id = node["data"]["id"]
        block_name = node["data"].get("name", block_id)

        # Submodule nodes are dispatched to gen_submodule regardless of their
        # dynamic block_id (which may be "subsystem_<ts>" rather than "module").
        if _is_submodule_node(node):
            L.append(f"        # {block_name} (submodule)")
            code_lines, node_files = gen_submodule(node, signal_map, edges, simulation_mode=simulation_mode)
            extra_files.extend(node_files)
            for line in code_lines:
                L.append(f"        {line}")
            L.append("")
            continue

        gen = GENERATORS.get(block_id)

        if block_id == "trueDualRAM":
            instance = "_trueDualRAM_" + sanitize_identifier(node["id"])
            port = node["data"]["outputPorts"][0]
            storage_width, storage_signed = ram_storage_format(port)
            words = [int(word.strip()) for word in str(get_param_value(node, "words", "0,0,0,0")).split(",")]
            words = resolve_ram_image(words, get_param_value(node, "depth", 0))
            L.extend([
                f"        {instance} = _FlowTrueDualRAMKernel(width={storage_width}, words={words!r}, signed_data={storage_signed!r}, mode_a={get_param_value(node, 'modeA', 'read_first')!r}, mode_b={get_param_value(node, 'modeB', 'read_first')!r})",
                f"        m.submodules.{instance} = {instance}",
                f"        m.d.comb += [{instance}.enable.eq(1), {instance}.reset.eq(self.rst)]",
            ])
            for index, field in enumerate(("addr_a", "write_data_a", "addr_b", "write_data_b", "we_a", "we_b")):
                L.append(f"        m.d.comb += {instance}.{field}.eq({_memory_input(node, index, signal_map)})")
            for index, field in enumerate(("data_a", "data_b", "collision")):
                L.extend('        ' + line for line in _memory_output(node, index, f'{instance}.{field}', edges))
            if simulation_mode:
                L.append(f"        self._memories[{instance!r}] = {instance}.memory.data")
                L.append(f"        self._fault_sigs[{node['id']!r}] = ({instance}.collision, {node['data'].get('name', node['id'])!r})")
                registers = [(f"read_{i}", f"{instance}.reads[{i}].data") for i in range(2)]
                registers += [(f"valid_{i}", f"{instance}.valids[{i}]") for i in range(2)]
                registers += [("collision", f"{instance}.collision")]
                for suffix, signal in registers:
                    key = instance + "_" + suffix
                    L.extend([f"        self._sigs[{key!r}] = {signal}", f"        self._state_sigs[{key!r}] = {signal}"])
            continue

        if block_id in {"rom", "ram", "simpleDualRAM", "dualRAM"}:
            writable = block_id != "rom"
            output = _out(node["id"], _op(node, 0), edges)
            address = _in(node["id"], _ip(node, 0), signal_map)
            port = node["data"]["outputPorts"][0]
            storage_width, storage_signed = ram_storage_format(port)
            words = [int(word.strip()) for word in str(get_param_value(node, "words", "0,0,0,0" if writable else "0,1,2,3")).split(",")]
            if writable:
                words = resolve_ram_image(words, get_param_value(node, "depth", 0))
            instance = "_" + block_id + "_" + sanitize_identifier(node["id"])
            # A ROM read can be held by a clock enable (like a vendor block RAM's CE pin).
            enable_port = next((p for p in node["data"].get("inputPorts", []) if p.get("id") == "enable"), None)
            use_enable = block_id == "rom" and bool(get_param_value(node, "useClockEnable", False)) and enable_port is not None
            enable_expression = _in(node["id"], "enable", signal_map) if use_enable else "1"
            kernel = {"ram":"_FlowRAMKernel", "rom":"_FlowROMKernel", "simpleDualRAM":"_FlowSimpleDualRAMKernel", "dualRAM":"_FlowDualRAMKernel"}[block_id]
            options = f", mode={get_param_value(node, 'mode', 'read_first')!r}" if writable else ""
            if block_id == "dualRAM":
                options += f", writer_mode={get_param_value(node, 'writerMode', 'read_first')!r}"
            L.extend([
                f"        {instance} = {kernel}(width={storage_width}, words={words!r}, signed_data={storage_signed!r}{options})",
                f"        m.submodules.{instance} = {instance}",
                f"        m.d.comb += [{instance}.addr.eq({address}), {instance}.enable.eq({enable_expression}), {instance}.reset.eq(self.rst)]",
            ])
            L.extend('        ' + line for line in _memory_output(node, 0, f'{instance}.data', edges))
            if block_id in {"simpleDualRAM", "dualRAM"}:
                L.append(f"        m.d.comb += {instance}.read_addr.eq({_in(node['id'], _ip(node, 2), signal_map)})")
            if block_id == "dualRAM":
                L.extend('        ' + line for line in _memory_output(node, 1, f'{instance}.writer_data', edges))
            if writable:
                L.append(f"        m.d.comb += [{instance}.write_data.eq({_memory_input(node, 1, signal_map)}), {instance}.write_enable.eq({_in(node['id'], 'we', signal_map)})]")
                if simulation_mode:
                    L.append(f"        self._memories[{instance!r}] = {instance}.memory.data")
            if simulation_mode:
                registers = [("read", f"{instance}.read.data"), ("valid", f"{instance}.valid")]
                if block_id == "dualRAM":
                    registers += [("writer_read", f"{instance}.writer_read.data"), ("writer_valid", f"{instance}.writer_valid")]
                for suffix, signal in registers:
                    key = instance + "_" + suffix
                    L.extend([f"        self._sigs[{key!r}] = {signal}", f"        self._state_sigs[{key!r}] = {signal}"])
            continue

        if block_id in ROUTING_KINDS:
            L.append(f"        # {block_name} ({block_id}) — lossless signal wiring")
            for output_handle, input_handle in routing_assignments(node):
                L.append(f"        m.d.comb += {_out(node['id'], output_handle, edges)}.eq({_in(node['id'], input_handle, signal_map)})")
            continue

        if gen is None:
            raise ValueError(f"No HDL lowering for {block_id!r} on {node['id']}")

        if block_id == "quantize":
            L.append(f"        # {block_name} ({block_id}) — explicit fixed-point cast")
            code_lines = gen_quantize(node, signal_map, edges)
            for line in code_lines:
                L.append(f"        {line}")
            L.append("")
            continue

        # Determine whether expansion is needed from any input/output port
        all_ports = node["data"].get("inputPorts", []) + node["data"].get("outputPorts", [])
        has_complex = any(p.get("dataType") == "complex" for p in all_ports)
        if block_id == 'abs' and has_complex:
            port = node['data']['inputPorts'][0]
            lanes = port.get('parallelization', 1)
            for lane in range(lanes):
                suffix = f'_{lane}' if lanes > 1 else ''
                lines = magnitude_lines(sanitize_identifier(f"{node['id']}_mag{suffix}"),
                    _in(node['id'], _ip(node, 0) + '_re' + suffix, signal_map),
                    _in(node['id'], _ip(node, 0) + '_im' + suffix, signal_map),
                    _out(node['id'], _op(node, 0) + suffix, edges), port['widthValue'], port.get('signed', False))
                L.extend('        ' + line for line in lines)
            continue
        rep_port = next((p for p in all_ports if p.get("parallelization", 1) > 1), None)
        if block_id == "fir" and rep_port is not None:
            raise ValueError("FIR currently supports scalar signals at one sample per cycle only")
        if block_id == "fir":
            data_ports = [all_ports[0], node['data']['outputPorts'][0]]
            if len({p.get('dataType') == 'complex' for p in data_ports}) != 1:
                raise ValueError("FIR input/output complexity must match")

        complex_arithmetic = (
            block_id in {"adder", "subtractor", "multiplier"}
            and all(p.get("dataType") == "complex" for p in all_ports)
        )
        if complex_arithmetic:
            L.append(f"        # {block_name} ({block_id}) — complex arithmetic")
            samples_per_cycle = max(int(p.get("parallelization", 1)) for p in all_ports)
            lanes = range(samples_per_cycle) if samples_per_cycle > 1 else (None,)
            for lane in lanes:
                for line in gen_complex_arithmetic(node, signal_map, edges, lane):
                    L.append(f"        {line}")
            L.append("")
            continue

        if not has_complex and rep_port is None:
            # Scalar path — call generator once, unchanged
            if block_id == "delay":
                code_lines, node_files = gen_delay(node, signal_map, edges, simulation_mode), []
            elif block_id == "accumulator":
                code_lines, node_files = gen_accumulator(node, signal_map, edges, simulation_mode), []
            elif block_id == "fir":
                code_lines, node_files = gen_fir(node, signal_map, edges, simulation_mode), []
            elif block_id == "nco":
                code_lines, node_files = gen_nco(node, signal_map, edges, simulation_mode), []
            else:
                code_lines, node_files = gen(node, signal_map, edges)
            extra_files.extend(node_files)
            L.append(f"        # {block_name} ({block_id})")
            for line in code_lines:
                L.append(f"        {line}")
            L.append("")
        else:
            # Expanded path: generate one instance per physical lane.
            in_expansions = [expand_port(p) for p in node["data"].get("inputPorts", [])]
            out_expansions = [expand_port(p) for p in node["data"].get("outputPorts", [])]
            n_lanes = max(
                (len(e) for e in in_expansions + out_expansions if e),
                default=1,
            )

            desc = "complex" if has_complex else f"{n_lanes} lane(s)"
            L.append(f"        # {block_name} ({block_id}) — {desc}")
            for lane_idx in range(n_lanes):
                def lane_port(port, expansion, idx):
                    h = expansion[idx]["handleId"] if idx < len(expansion) else expansion[-1]["handleId"]
                    return {**port, "id": h, "name": h, "parallelization": 1, "dataType": "int"}

                virtual_in = [
                    lane_port(p, exp, lane_idx)
                    for p, exp in zip(node["data"].get("inputPorts", []), in_expansions)
                ]
                virtual_out = [
                    lane_port(p, exp, lane_idx)
                    for p, exp in zip(node["data"].get("outputPorts", []), out_expansions)
                ]
                virtual_node = {
                    **node,
                    **({"_fir_component": f"_{lane_idx}"} if block_id == "fir" else {}),
                    "data": {**node["data"], "inputPorts": virtual_in, "outputPorts": virtual_out},
                }

                if block_id == "delay":
                    code_lines, node_files = gen_delay(virtual_node, signal_map, edges, simulation_mode), []
                elif block_id == "accumulator":
                    code_lines, node_files = gen_accumulator(virtual_node, signal_map, edges, simulation_mode), []
                elif block_id == "fir":
                    code_lines, node_files = gen_fir(virtual_node, signal_map, edges, simulation_mode), []
                else:
                    code_lines, node_files = gen(virtual_node, signal_map, edges)
                extra_files.extend(node_files)
                for line in code_lines:
                    L.append(f"        {line}")
            L.append("")

    # Named input observation wires use the actual HDL driver, never a shadow model.
    for node in internal_sorted:
        if not simulation_mode:
            L.append(origin(node))
        if _is_submodule_node(node):
            continue
        for port in node["data"].get("inputPorts", []):
            for expanded in expand_port(port):
                handle_id = expanded["handleId"]
                alias = readable_names[(node["id"], "input", handle_id)]
                shape = amaranth_shape(port.get("widthValue", 1), port.get("signed", False))
                driver = signal_map.get((node["id"], handle_id), "0")
                if simulation_mode:
                    # Record the same typed wire so wide/complex samples remain exact.
                    L.extend([
                        f"        self._sigs[{alias!r}] = Signal({shape}, name={alias!r})",
                        f"        m.d.comb += self._sigs[{alias!r}].eq({driver})",
                    ])
                else:
                    L.append(f"        m.d.comb += Signal({shape}, name={alias!r}).eq({driver})")

    # elaborate: output assignments
    if out_port_nodes:
        L.append("        # Output assignments")
    for node in out_port_nodes:
        if not simulation_mode:
            L.append(origin(node))
        node_name = sanitize_identifier(node["data"].get("name", node["id"]))
        for port in node["data"].get("inputPorts", []):
            for expanded in expand_port(port):
                handle_id = expanded["handleId"]
                drv = signal_map.get((node["id"], handle_id), "0")
                suffix = handle_id[len(port["id"]):] if handle_id != port["id"] else ""
                out_sig = node_name + suffix
                L.append(f"        m.d.comb += self.{out_sig}.eq({drv})")

    if not simulation_mode:
        L.append("        # flow-origin []")
    L.append("")
    if is_sequential_class:
        L += [
            "        # Insert synchronous reset muxes driven by the explicit reset port",
            "        return ResetInserter({\"sync\": self.rst})(m)",
        ]
    else:
        L.append("        return m")
    L.append("")

    return L, extra_files


# ---------------------------------------------------------------------------
# Main generator
# ---------------------------------------------------------------------------

def _collect_inst_class_map(nodes_: list, acc: dict, path: tuple[str, ...] = (), ids: tuple[str, ...] = ()) -> None:
    """Assign compiler-private scoped classes on the normalized copy only."""
    for node in nodes_:
        node["_flow_path"] = (*ids, node["id"])
        if _is_submodule_node(node):
            child_path = (*path, subsystem_identifier(node["id"]))
            node["_hdl_class_name"] = "FlowSub_" + "__".join(child_path)
            acc[".".join(child_path)] = _node_class_name(node)
            inner_nodes = node["data"].get("graph", {}).get("nodes", [])
            _collect_inst_class_map(inner_nodes, acc, child_path, node["_flow_path"])


def generate_amaranth(
    module_config: dict,
    simulation_mode: bool = False,
) -> tuple[str, list[dict], dict[str, list[str]], dict[str, str]]:
    """
    Returns (amaranth_source, extra_files, class_registry, inst_class_map).

    amaranth_source  — complete Python source with all classes (submodules first,
                       then top-level); suitable for simulation and import.
    extra_files      — blackbox HDL files that must be compiled alongside.
    class_registry   — ordered dict mapping class_name -> body lines for each
                       submodule class (excluding the top-level).
    inst_class_map   — maps encoded dot-separated instance paths to class names;
                       used to partition one Verilog conversion into separate files.

    Raises ValueError on graph cycles.
    """
    module_config, _ = normalize_and_validate_ir(
        module_config,
        required_capability="hardwareSimulation" if simulation_mode else None,
    )
    nodes = module_config["graph"]["nodes"]
    raw_name = module_config.get("name", "flow_module")
    class_name = to_class_name(raw_name) or "FlowModule"

    extra_files: list[dict] = []

    # -----------------------------------------------------------------------
    # Collect all submodule class definitions (depth-first)
    # class_registry preserves insertion order (Python 3.7+)
    # -----------------------------------------------------------------------
    # Scope identities before emitting any class or child reference.
    inst_class_map: dict[str, str] = {}
    _collect_inst_class_map(nodes, inst_class_map)
    class_registry: dict[str, list[str]] = {}
    _collect_submodule_classes(nodes, simulation_mode, class_registry, extra_files)

    # -----------------------------------------------------------------------
    # Generate the top-level class
    # -----------------------------------------------------------------------
    top_lines, top_extra = _generate_single_class(module_config, simulation_mode)
    extra_files.extend(top_extra)

    # -----------------------------------------------------------------------
    # Assemble combined source file (all classes + __main__)
    # -----------------------------------------------------------------------
    HEADER = [
        "from amaranth import *",
        "from amaranth.hdl import signed, unsigned",
        "",
        "",
    ]

    L: list[str] = [
        "# Generated by flow — do not edit",
        f"# Module: {raw_name}",
        "",
        *HEADER,
    ]

    # Submodule classes first (dependencies before users)
    if any(any(kernel in line for kernel in ("_FlowROMKernel(", "_FlowRAMKernel(", "_FlowSimpleDualRAMKernel(", "_FlowDualRAMKernel(", "_FlowTrueDualRAMKernel(")) for lines in [top_lines, *class_registry.values()] for line in lines):
        import inspect
        from .memory_primitives import SynchronousROM, SinglePortRAM, SimpleDualPortRAM, DualPortRAM, TrueDualPortRAM, validate_rom_image, validate_ram_config
        L.extend(["from amaranth.lib.memory import Memory as _FlowMemory", "",
                  inspect.getsource(validate_rom_image),
                  inspect.getsource(SynchronousROM).replace("class SynchronousROM(", "class _FlowROMKernel(").replace("Memory(shape=", "_FlowMemory(shape="),
                  inspect.getsource(validate_ram_config),
                  inspect.getsource(SinglePortRAM).replace("class SinglePortRAM(", "class _FlowRAMKernel(").replace("Memory(shape=", "_FlowMemory(shape="),
                  inspect.getsource(SimpleDualPortRAM).replace("class SimpleDualPortRAM(SinglePortRAM)", "class _FlowSimpleDualRAMKernel(_FlowRAMKernel)"),
                  inspect.getsource(DualPortRAM).replace("class DualPortRAM(SimpleDualPortRAM)", "class _FlowDualRAMKernel(_FlowSimpleDualRAMKernel)"),
                  inspect.getsource(TrueDualPortRAM).replace("class TrueDualPortRAM(", "class _FlowTrueDualRAMKernel(").replace("Memory(shape=", "_FlowMemory(shape=")])
    for sub_lines in class_registry.values():
        L.extend(sub_lines)
        L.append("")

    # Top-level class
    L.extend(top_lines)

    # __main__ entry point
    L += [
        "",
        'if __name__ == "__main__":',
        "    import sys",
        f"    dut = {class_name}()",
        "    target = sys.argv[1] if len(sys.argv) > 1 else 'verilog'",
        "    if target == 'verilog':",
        "        from amaranth.back.verilog import convert",
        "        print(convert(dut, ports=dut.ports()))",
        "    elif target == 'vhdl':",
        "        from amaranth.back.vhdl import convert",
        "        print(convert(dut, ports=dut.ports()))",
        "    elif target == 'rtlil':",
        "        from amaranth.back.rtlil import convert",
        "        print(convert(dut, ports=dut.ports()))",
    ]

    return "\n".join(L), extra_files, class_registry, inst_class_map
