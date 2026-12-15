"""
Per-block SystemVerilog code generators.

Each generator returns (code_lines: list[str], extra_files: list[dict]).
code_lines are unindented — the caller adds indentation.
extra_files are {filename, content} dicts for blackbox HDL files.
"""

from .graph_utils import (
    natural_port_key,
    output_signal_name,
    sanitize_identifier,
    get_param_value,
    port_width_str,
    port_signed_str,
)


def _input(node_id, port_id, signal_map):
    sig = signal_map.get((node_id, port_id))
    return sig if sig is not None else "'0"


def _output(node_id, port_id):
    return output_signal_name(node_id, port_id)


def _ip(node, index, fallback="din_0"):
    ports = node["data"].get("inputPorts", [])
    return ports[index]["id"] if len(ports) > index else fallback


def _op(node, index, fallback="dout_0"):
    ports = node["data"].get("outputPorts", [])
    return ports[index]["id"] if len(ports) > index else fallback


# ---------------------------------------------------------------------------
# Arithmetic
# ---------------------------------------------------------------------------

def _aligned_operands(node, a, b):
    """Shift the operand with fewer fraction bits left so both share the larger binary point."""
    ports = node["data"].get("inputPorts", [])
    fractions = [int(ports[i].get("fractionBits", 0) or 0) if len(ports) > i else 0 for i in (0, 1)]
    common = max(fractions)
    return [f"({s} << {common - f})" if common - f else s for s, f in zip((a, b), fractions)]


def gen_adder(node, signal_map):
    nid = node["id"]
    a, b = _aligned_operands(node, _input(nid, _ip(node, 0), signal_map), _input(nid, _ip(node, 1), signal_map))
    out = _output(nid, _op(node, 0))
    return [f"// Adder: {node['data']['name']}", f"assign {out} = {a} + {b};"], []


def gen_subtractor(node, signal_map):
    nid = node["id"]
    a, b = _aligned_operands(node, _input(nid, _ip(node, 0), signal_map), _input(nid, _ip(node, 1), signal_map))
    out = _output(nid, _op(node, 0))
    return [f"// Subtractor: {node['data']['name']}", f"assign {out} = {a} - {b};"], []


def gen_multiplier(node, signal_map):
    nid = node["id"]
    a   = _input(nid, _ip(node, 0), signal_map)
    b   = _input(nid, _ip(node, 1), signal_map)
    out = _output(nid, _op(node, 0))
    return [f"// Multiplier: {node['data']['name']}", f"assign {out} = {a} * {b};"], []


# ---------------------------------------------------------------------------
# Bit shifts
# ---------------------------------------------------------------------------

def gen_bit_shift_left(node, signal_map):
    nid = node["id"]
    in_sig = _input(nid, _ip(node, 0), signal_map)
    out = _output(nid, _op(node, 0))
    has_amount_port = any(p["id"] == "amount" for p in node["data"].get("inputPorts", []))
    amount = _input(nid, "amount", signal_map) if has_amount_port else get_param_value(node, "amount", 1)
    return [f"// Bit Shift Left: {node['data']['name']}", f"assign {out} = {in_sig} << {amount};"], []


def gen_bit_shift_right(node, signal_map):
    nid = node["id"]
    in_sig = _input(nid, _ip(node, 0), signal_map)
    out = _output(nid, _op(node, 0))
    has_amount_port = any(p["id"] == "amount" for p in node["data"].get("inputPorts", []))
    amount = _input(nid, "amount", signal_map) if has_amount_port else get_param_value(node, "amount", 1)
    arithmetic = get_param_value(node, "arithmetic", False)
    expr = f"$signed({in_sig}) >>> {amount}" if arithmetic else f"{in_sig} >> {amount}"
    return [f"// Bit Shift Right ({'arith' if arithmetic else 'logical'}): {node['data']['name']}",
            f"assign {out} = {expr};"], []


# ---------------------------------------------------------------------------
# Bit concatenation
# ---------------------------------------------------------------------------

def gen_bit_concat(node, signal_map):
    nid = node["id"]
    input_ports = sorted(node["data"].get("inputPorts", []), key=natural_port_key)
    signals = [_input(nid, p["id"], signal_map) for p in input_ports]
    out = _output(nid, _op(node, 0))
    concat = ", ".join(signals)
    return [f"// Bit Concat: {node['data']['name']}", f"assign {out} = {{{concat}}};"], []


# ---------------------------------------------------------------------------
# Logical operators
# ---------------------------------------------------------------------------

def gen_logical_and(node, signal_map):
    nid = node["id"]
    return [f"// Logical AND: {node['data']['name']}",
            f"assign {_output(nid, _op(node,0))} = {_input(nid, _ip(node,0), signal_map)} & {_input(nid, _ip(node,1), signal_map)};"], []


def gen_logical_or(node, signal_map):
    nid = node["id"]
    return [f"// Logical OR: {node['data']['name']}",
            f"assign {_output(nid, _op(node,0))} = {_input(nid, _ip(node,0), signal_map)} | {_input(nid, _ip(node,1), signal_map)};"], []


def gen_logical_xor(node, signal_map):
    nid = node["id"]
    return [f"// Logical XOR: {node['data']['name']}",
            f"assign {_output(nid, _op(node,0))} = {_input(nid, _ip(node,0), signal_map)} ^ {_input(nid, _ip(node,1), signal_map)};"], []


def gen_compare(node, signal_map):
    """Value comparison: operands are sign-extended and fraction-aligned before comparing."""
    nid = node["id"]
    operators = {"eq": "==", "ne": "!=", "lt": "<", "le": "<=", "gt": ">", "ge": ">="}
    operation = next((p.get("value") for p in node["data"].get("params", []) if p.get("id") == "operation"), "eq")
    if operation not in operators:
        raise ValueError(f"Unsupported compare operation: {operation!r}")
    ports = node["data"]["inputPorts"][:2]
    fractions = [int(p.get("fractionBits", 0)) for p in ports]
    common = max(fractions)
    operands = []
    for index, port in enumerate(ports):
        signal = _input(nid, _ip(node, index), signal_map)
        width = int(port.get("widthValue", 1))
        extended = f"$signed({signal})" if port.get("signed", False) else f"$signed({{1'b0, {signal}}})"
        shift = common - fractions[index]
        operands.append(f"({extended} <<< {shift})" if shift else f"({extended})")
    return [f"// Compare ({operation}): {node['data']['name']}",
            f"assign {_output(nid, _op(node,0))} = {operands[0]} {operators[operation]} {operands[1]};"], []


def gen_logical_not(node, signal_map):
    nid = node["id"]
    return [f"// Logical NOT: {node['data']['name']}",
            f"assign {_output(nid, _op(node,0))} = ~{_input(nid, _ip(node,0), signal_map)};"], []


# ---------------------------------------------------------------------------
# Constant
# ---------------------------------------------------------------------------

def gen_constant(node, signal_map):
    nid = node["id"]
    out = _output(nid, _op(node, 0))
    value = get_param_value(node, "value", 0)
    ports = node["data"].get("outputPorts", [{}])
    w = ports[0].get("widthValue", 1) if ports else 1
    signed = ports[0].get("signed", False) if ports else False
    s = "s" if signed else ""
    return [f"// Constant: {node['data']['name']}", f"assign {out} = {w}'{s}d{value};"], []


# ---------------------------------------------------------------------------
# Mux / Demux
# ---------------------------------------------------------------------------

def gen_mux2(node, signal_map):
    nid = node["id"]
    ip = node["data"].get("inputPorts", [])
    sel_id = ip[0]["id"] if ip else "sel"
    a_id   = ip[1]["id"] if len(ip) > 1 else "din_0"
    b_id   = ip[2]["id"] if len(ip) > 2 else "din_1"
    sel = _input(nid, sel_id, signal_map)
    a   = _input(nid, a_id, signal_map)
    b   = _input(nid, b_id, signal_map)
    out = _output(nid, _op(node, 0))
    return [f"// Mux2: {node['data']['name']}", f"assign {out} = {sel} ? {a} : {b};"], []


def gen_mux_n(node, signal_map):
    nid = node["id"]
    ip = node["data"].get("inputPorts", [])
    sel_id = ip[0]["id"] if ip else "sel"
    sel = _input(nid, sel_id, signal_map)
    out = _output(nid, _op(node, 0))
    n = int(get_param_value(node, "numInputs", 2))
    data_ports = ip[1:n + 1]
    lines = [
        f"// MuxN ({n}-to-1): {node['data']['name']}",
        "always_comb begin",
        f"    case ({sel})",
    ]
    for i, port in enumerate(data_ports):
        d = _input(nid, port["id"], signal_map)
        lines.append(f"        {i}: {out} = {d};")
    lines += [f"        default: {out} = '0;", "    endcase", "end"]
    return lines, []


def gen_demux2(node, signal_map):
    nid = node["id"]
    ip = node["data"].get("inputPorts", [])
    sel_id = ip[0]["id"] if ip else "sel"
    in_id  = ip[1]["id"] if len(ip) > 1 else "din_0"
    sel    = _input(nid, sel_id, signal_map)
    in_sig = _input(nid, in_id, signal_map)
    a = _output(nid, _op(node, 0))
    b = _output(nid, _op(node, 1, "dout_1"))
    return [
        f"// Demux2: {node['data']['name']}",
        f"assign {a} = ({sel} == 1'b0) ? {in_sig} : '0;",
        f"assign {b} = ({sel} == 1'b1) ? {in_sig} : '0;",
    ], []


def gen_multiport_switch(node, signal_map):
    nid = node["id"]
    ip = node["data"].get("inputPorts", [])
    sel_id = ip[0]["id"] if ip else "sel"
    sel = _input(nid, sel_id, signal_map)
    out = _output(nid, _op(node, 0))
    n = int(get_param_value(node, "numInputs", 2))
    data_ports = ip[1:n + 1]
    lines = [
        f"// Multiport Switch ({n} inputs): {node['data']['name']}",
        "always_comb begin",
        f"    case ({sel})",
    ]
    for i, port in enumerate(data_ports):
        d = _input(nid, port["id"], signal_map)
        lines.append(f"        {i}: {out} = {d};")
    lines += [f"        default: {out} = '0;", "    endcase", "end"]
    return lines, []


# ---------------------------------------------------------------------------
# Delay (sequential)
# ---------------------------------------------------------------------------

def gen_delay(node, signal_map):
    nid = node["id"]
    in_sig  = _input(nid, _ip(node, 0), signal_map)
    out_sig = _output(nid, _op(node, 0))
    n = int(get_param_value(node, "delay", 1))

    ports = node["data"].get("outputPorts", [{}])
    port = ports[0] if ports else {}
    w_str = port_width_str(port)
    s_str = port_signed_str(port)

    if n == 0:
        return [f"// Delay 0 (passthrough): {node['data']['name']}", f"assign {out_sig} = {in_sig};"], []

    if n == 1:
        return [
            f"// Delay 1: {node['data']['name']}",
            "always_ff @(posedge clk or negedge rst_n) begin",
            "    if (!rst_n) begin",
            f"        {out_sig} <= '0;",
            "    end else begin",
            f"        {out_sig} <= {in_sig};",
            "    end",
            "end",
        ], []

    # N-stage shift register
    sr = f"{sanitize_identifier(nid)}_sr"
    return [
        f"// Delay {n}: {node['data']['name']}",
        f"reg {s_str}{w_str}{sr} [0:{n - 1}];",
        "always_ff @(posedge clk or negedge rst_n) begin",
        "    if (!rst_n) begin",
        f"        for (int i = 0; i < {n}; i++) {sr}[i] <= '0;",
        "    end else begin",
        f"        {sr}[0] <= {in_sig};",
        f"        for (int i = 1; i < {n}; i++) {sr}[i] <= {sr}[i-1];",
        "    end",
        "end",
        f"assign {out_sig} = {sr}[{n - 1}];",
    ], []


# ---------------------------------------------------------------------------
# Blackbox (user-supplied HDL)
# ---------------------------------------------------------------------------

def gen_blackbox(node, signal_map):
    nid = node["id"]
    module_name = get_param_value(node, "module_name", f"blackbox_{sanitize_identifier(nid)}")
    hdl_language = get_param_value(node, "hdl_language", "verilog")
    hdl_content = get_param_value(node, "hdl_content", "")

    port_connections = []
    for port in node["data"].get("inputPorts", []):
        sig = _input(nid, port["id"], signal_map)
        port_connections.append(f"    .{port['id']}({sig})")
    for port in node["data"].get("outputPorts", []):
        sig = _output(nid, port["id"])
        port_connections.append(f"    .{port['id']}({sig})")
    port_connections += ["    .clk(clk)", "    .rst_n(rst_n)"]

    ext = {"verilog": ".v", "systemverilog": ".sv", "vhdl": ".vhd", "amaranth": ".py"}.get(
        hdl_language, ".v"
    )
    extra_files = [{"filename": f"{module_name}{ext}", "content": hdl_content}] if hdl_content else []

    lines = (
        [f"// Blackbox: {node['data']['name']} ({module_name})", f"{module_name} {sanitize_identifier(nid)} ("]
        + [c + "," for c in port_connections[:-1]]
        + ([port_connections[-1]] if port_connections else [])
        + [");"]
    )
    return lines, extra_files


# ---------------------------------------------------------------------------
# Dispatch table
# ---------------------------------------------------------------------------

GENERATORS = {
    "adder": gen_adder,
    "subtractor": gen_subtractor,
    "multiplier": gen_multiplier,
    "bitShiftLeft": gen_bit_shift_left,
    "bitShiftRight": gen_bit_shift_right,
    "bitConcat": gen_bit_concat,
    "logicalAnd": gen_logical_and,
    "logicalOr": gen_logical_or,
    "logicalXor": gen_logical_xor,
    "compare": gen_compare,
    "logicalNot": gen_logical_not,
    "constant": gen_constant,
    "mux2": gen_mux2,
    "muxN": gen_mux_n,
    "demux2": gen_demux2,
    "multiportSwitch": gen_multiport_switch,
    "delay": gen_delay,
    "blackbox": gen_blackbox,
}
