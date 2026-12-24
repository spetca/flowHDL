"""Inspectable DSP circuits built only from ordinary graph primitives.

Each builder returns a Flow IR module that simulates through the generated
Amaranth hardware model and exports to Verilog like any hand-drawn graph.
Algorithms are textbook DSP (moving sum, CIC, CORDIC); no third-party RTL is
ported. Third-party RTL is used only as a test oracle (see tests/reference_oracles.py).
"""
from math import ceil, log2

from flow_compiler.fir_graphs import build_fir_graph, fir_summary, validate_fir_parameters


def fmt(width, fraction=0, signed=True, complex=False):
    return {'widthValue': width, 'fractionBits': fraction,
            'dataType': 'complex' if complex else ('fixed' if fraction else 'int'),
            'signed': signed, 'parallelization': 1, 'minWidth': 1, 'maxWidth': 512}


class GraphBuilder:
    """Collect nodes and edges. A signal is a ``(node_id, handle, port_shape)`` tuple."""

    def __init__(self, name, description, icon):
        self.name, self.description, self.icon = name, description, icon
        self.nodes, self.edges = [], []

    def node(self, id, kind, sources, shape, x=0, y=0, params=None, outputs=None, input_names=None):
        names = input_names or [f'din_{i}' for i in range(len(sources))]
        ins = [{'id': n, 'name': n, **s[2]} for n, s in zip(names, sources)]
        if outputs is not None:
            outs = [{'id': h, 'name': h, **s} for h, s in outputs]
        else:
            outs = [] if shape is None else [{'id': 'dout_0', 'name': 'dout_0', **shape}]
        self.nodes.append({'id': id, 'type': 'defaultNode', 'position': {'x': x, 'y': y}, 'data': {
            'id': kind, 'name': id, 'type': 'defaultNode', 'description': self.description, 'icon': kind,
            'inputPorts': ins, 'outputPorts': outs,
            'params': [{'id': k, 'name': k, 'value': v} for k, v in (params or {}).items()]}})
        for name, source in zip(names, sources):
            self.edges.append({'id': f'{source[0]}_{source[1]}__{id}_{name}', 'type': 'default',
                               'source': source[0], 'sourceHandle': source[1], 'target': id,
                               'targetHandle': name})
        handle = outs[0]['id'] if outs else 'dout_0'
        return (id, handle, shape)

    def output(self, signal, name, x=0, y=0):
        return self.node(name, 'outPort', [signal], None, x, y)

    def complex_output(self, real, imag, name, *, split, suffix=""):
        """Keep legacy split pins or group the same components without a register."""
        if split:
            self.output(real, name + "_re" + suffix)
            self.output(imag, name + "_im" + suffix)
        else:
            shape = {**real[2], "dataType": "complex"}
            pair = self.node(name + "_join", "realImagToComplex", [real, imag], shape)
            self.output(pair, name + suffix)

    def delay(self, id, source, count, x=0, y=0, **params):
        if not count:
            return source
        return self.node(id, 'delay', [source], source[2], x, y,
                         {'delay': count, 'initialValue': 0, **params})

    def module(self):
        return {'format': 'flow-ir', 'formatVersion': 2, 'id': 'module', 'name': self.name,
                'description': self.description, 'icon': self.icon, 'params': [],
                'combinatorial': False, 'parallelization': 1, 'hdl': '',
                'graph': {'nodes': self.nodes, 'edges': self.edges}}


def validate_counter(p):
    if p['terminalCount'] >= 1 << p['width']:
        raise ValueError("terminalCount must fit in the unsigned count width")


def counter_summary(p, candidate):
    terminal = p['terminalCount']
    return {'latency': 1, 'initiationInterval': 1, 'outputWidth': p['width'],
            'terminalCount': str(terminal if terminal >= 0 else (1 << p['width']) - 1)}


def build_counter(p, *, rollover):
    """The flag decodes the current count. Reset has priority over enable."""
    width, limit = p['width'], p['terminalCount']
    word, bit = fmt(width, signed=False), fmt(1, signed=False)
    name = 'rollover_counter' if rollover else 'stop_counter'
    g = GraphBuilder(name, 'Unsigned counter with synchronous reset', 'Count')
    enable = g.node('enable', 'inPort', [], bit)
    reset = g.node('reset', 'inPort', [], bit)
    state = ('state', 'dout_0', word)
    one = g.node('one', 'constant', [], bit, params={'value': 1})
    total = g.node('increment', 'adder', [state, one], fmt(width+1, signed=False))
    low = g.node('low_bits', 'bitSlice', [total], word, params={'hi': width-1, 'lo': 0})
    if limit == -1:
        # Carry detects all ones without storing a wide integer in the editor.
        flag = g.node('at_limit', 'bitSlice', [total], bit, params={'hi': width, 'lo': width})
    else:
        last = g.node('limit', 'constant', [], word, params={'value': limit})
        flag = g.node('at_limit', 'compare', [state, last], bit, params={'operation': 'eq'})
    on_limit = g.node('zero', 'constant', [], word, params={'value': 0}) if rollover else state
    nxt = g.node('next_count', 'mux2', [flag, on_limit, low], word,
                 input_names=['sel', 'din_0', 'din_1'])
    g.node('state', 'delay', [nxt, enable, reset], word,
           params={'delay': 1, 'initialValue': 0, 'useClockEnable': True, 'useLocalReset': True},
           input_names=['din_0', 'enable', 'reset'])
    g.output(state, 'count')
    g.output(flag, 'terminal')
    return g.module()


# --- Boxcar (moving sum) ---------------------------------------------------------------

def boxcar_output_width(p):
    """Exact-sum width. Unsigned data gains a sign bit so the accumulator stays signed."""
    return p['width'] + ceil(log2(p['length'])) + (0 if p['signed'] else 1)


def validate_boxcar_parameters(p):
    if p['length'] < 2:
        raise ValueError('Boxcar length must be at least 2')


def boxcar_summary(p, candidate):
    # The accumulator state is updated on the same edge that presents the new sample.
    return {'latency': 0, 'initiationInterval': 1, 'length': p['length'],
            'outputWidth': boxcar_output_width(p), 'nodeCount': len(candidate['graph']['nodes'])}


def build_boxcar_graph(p):
    """y[n] = x[n] + x[n-1] + ... + x[n-length+1], computed recursively.

    ``y[n] = y[n-1] + x[n] - x[n-length]`` with a ``length``-deep delay, a
    subtractor and one registered accumulator. The output has ``ceil(log2(length))``
    guard bits, so the sum is exact and never wraps. Window state starts at zero.

    Unsigned samples are first converted to signed with one extra bit. Without it
    the difference ``x[n] - x[n-length]`` would wrap in an unsigned word and then
    be zero-extended into the accumulator, adding a spurious ``2**(width+1)``
    whenever the input falls.
    """
    g = GraphBuilder('boxcar', 'Generated boxcar moving-sum stage', 'Boxcar')
    width, signed = p['width'], p['signed']
    x = g.node('x', 'inPort', [], fmt(width, 0, signed), 0, 0)
    sample = x
    if not signed:
        sample = g.node('as_signed', 'quantize', [x], fmt(width + 1, 0, True), 240, 0,
                        {'rounding': 'floor', 'overflow': 'wrap'},
                        outputs=[('dout_0', fmt(width + 1, 0, True)), ('overflow', fmt(1, 0, False))])
        sample = (sample[0], 'dout_0', sample[2])
    old = g.delay('window', sample, p['length'], 480, 0)
    difference = g.node('difference', 'subtractor', [sample, old],
                        fmt(sample[2]['widthValue'] + 1, 0, True), 720, 0)
    total = g.node('sum', 'accumulator', [difference], fmt(boxcar_output_width(p), 0, True), 960, 0,
                   {'initialValue': 0, 'useClockEnable': False, 'useLocalReset': False})
    g.output(total, 'y', 1200, 0)
    return g.module()


# --- CIC decimator -----------------------------------------------------------------------

def cic_register_width(p):
    """Hogenauer full-precision width: input bits plus ``stages * log2(rate)`` of gain."""
    return p['width'] + p['stages'] * p['rateLog2']


def validate_cic_parameters(p):
    if cic_register_width(p) > 128:
        raise ValueError('CIC register width width + stages*rateLog2 must not exceed 128 bits')


def cic_summary(p, candidate):
    return {'latency': 0, 'initiationInterval': 1, 'decimation': 1 << p['rateLog2'],
            'stages': p['stages'], 'outputWidth': cic_register_width(p),
            'dcGain': (1 << p['rateLog2']) ** p['stages'], 'nodeCount': len(candidate['graph']['nodes'])}


def build_cic_decimator_graph(p):
    """N-stage CIC decimator for power-of-two rates, on the existing clock.

    Integrators run every clock. A free-running ``rateLog2``-bit counter raises
    ``strobe`` once per ``rate`` clocks (when the counter value *before* an edge is
    ``rate - 1``). Comb stages and the output sampler advance only on that
    strobe through clock-enabled delays, so there is no generated clock.
    ``valid`` is high on exactly the captures where ``y`` just changed.

    All integrator and comb arithmetic wraps modulo ``2**(width + stages*rateLog2)``;
    the final result is exact because the CIC transfer function has that much gain.
    """
    g = GraphBuilder('cic_decimator', 'Generated CIC decimator stage', 'CIC')
    width, stages, k = p['width'], p['stages'], p['rateLog2']
    full = cic_register_width(p)
    word, bit = fmt(full, 0, True), fmt(1, 0, False)
    counter_fmt = fmt(k, 0, False)

    def wrap(id, source, x, y):
        shape = fmt(full, 0, True)
        node = g.node(id, 'quantize', [source], shape, x, y, {'rounding': 'floor', 'overflow': 'wrap'},
                      outputs=[('dout_0', shape), ('overflow', fmt(1, 0, False))])
        return (node[0], 'dout_0', shape)

    x = g.node('x', 'inPort', [], fmt(width, 0, True), 0, 0)
    stream = wrap('extend', x, 240, 0)
    for i in range(stages):
        stream = g.node(f'integrator_{i}', 'accumulator', [stream], word, 480 + 240 * i, 0,
                        {'initialValue': 0, 'useClockEnable': False, 'useLocalReset': False})

    one = g.node('one', 'constant', [], fmt(1, 0, False), 0, 360, {'value': 1})
    phase = g.node('phase', 'accumulator', [one], counter_fmt, 240, 360,
                   {'initialValue': 0, 'useClockEnable': False, 'useLocalReset': False})
    plus_one = g.node('phase_plus_one', 'adder', [phase, one], fmt(k + 1, 0, False), 480, 360)
    strobe_signal = g.node('strobe_bit', 'bitSlice', [plus_one], bit, 720, 360, {'hi': k, 'lo': k})
    strobe = (strobe_signal[0], 'dout_0', bit)

    def enabled_delay(id, source, x, y):
        node = g.node(id, 'delay', [source, strobe], source[2], x, y,
                      {'delay': 1, 'initialValue': 0, 'useClockEnable': True, 'useLocalReset': False},
                      input_names=['din_0', 'enable'])
        return (node[0], 'dout_0', source[2])

    base = 480 + 240 * stages
    value = enabled_delay('sampler', stream, base, 0)
    for i in range(stages):
        previous = enabled_delay(f'comb_{i}_previous', value, base + 240 * (2 * i + 1), 0)
        difference = g.node(f'comb_{i}_difference', 'subtractor', [value, previous],
                            fmt(full + 1, 0, True), base + 240 * (2 * i + 1), 180)
        value = enabled_delay(f'comb_{i}_output', wrap(f'comb_{i}_wrap', difference, base + 240 * (2 * i + 2), 180),
                              base + 240 * (2 * i + 2), 0)
    valid = g.delay('valid_register', strobe, 1, 960, 360)
    g.output(value, 'y', base + 240 * (2 * stages + 2), 0)
    g.output(valid, 'valid', base + 240 * (2 * stages + 2), 360)
    g.output(strobe, 'strobe', base + 240 * (2 * stages + 2), 540)
    return g.module()


# --- CORDIC rotator --------------------------------------------------------------------

def cordic_angle_constants(angle_bits, stages):
    """Rounded ``atan(2**-i)`` in units where ``2**angle_bits`` is pi radians."""
    from math import atan, pi
    return [int(atan(2.0 ** -i) / pi * (1 << angle_bits) + 0.5) for i in range(stages)]


def validate_cordic_parameters(p):
    if p['stages'] > p['angleWidth'] - 1:
        raise ValueError('CORDIC stages must not exceed angleWidth - 1')


def cordic_summary(p, candidate):
    from math import atan, cos, sqrt
    gain = 1.0
    for i in range(p['stages']):
        gain *= sqrt(1 + 4.0 ** -i)
    return {'latency': p['stages'] + 1, 'initiationInterval': 1, 'stages': p['stages'],
            'angleConstants': cordic_angle_constants(p['angleWidth'] - 1, p['stages']),
            'gain': gain / 2, 'workingWidth': p['width'] + 2, 'nodeCount': len(candidate['graph']['nodes'])}


def build_cordic_rotator_graph(p):
    """Pipelined rotation-mode CORDIC: rotate ``(x, y)`` by the phase ``angle``.

    ``angle`` is an unsigned ``angleWidth``-bit phase where ``2**(angleWidth-1)`` is pi
    radians. The top two bits select the quadrant: for ``01`` and ``10`` the
    vector is negated first, leaving a residual angle within +-pi/2 for the
    iterations. Working words carry two guard bits. Each iteration registers
    ``x, y, angle``; the result drops one guard bit, so the net gain is ``K/2`` where
    ``K`` is the CORDIC gain (about 1.6468 for many stages). Latency is ``stages + 1``.
    """
    g = GraphBuilder('cordic_rotator', 'Generated CORDIC rotation stage', 'CORDIC')
    width, stages, angle_bits = p['width'], p['stages'], p['angleWidth']
    xw, zw = width + 2, angle_bits - 1
    data, phase = fmt(xw, 0, True), fmt(zw, 0, False)
    constants = cordic_angle_constants(zw, stages)

    def wrap(id, source, shape, x, y):
        node = g.node(id, 'quantize', [source], shape, x, y, {'rounding': 'floor', 'overflow': 'wrap'},
                      outputs=[('dout_0', shape), ('overflow', fmt(1, 0, False))])
        return (node[0], 'dout_0', shape)

    def slice_bits(id, source, hi, lo, x, y):
        shape = fmt(hi - lo + 1, 0, False)
        node = g.node(id, 'bitSlice', [source], shape, x, y, {'hi': hi, 'lo': lo})
        return (node[0], 'dout_0', shape)

    def mux(id, select, when_true, when_false, shape, x, y):
        node = g.node(id, 'mux2', [select, when_true, when_false], shape, x, y,
                      input_names=['sel', 'din_0', 'din_1'])
        return (node[0], 'dout_0', shape)

    x_in = g.node('x', 'inPort', [], fmt(width, 0, True), 0, 0)
    y_in = g.node('y', 'inPort', [], fmt(width, 0, True), 0, 300)
    z_in = g.node('angle', 'inPort', [], fmt(angle_bits, 0, False), 0, 600)

    # Quadrant fold: negate x and y when the top two angle bits differ.
    top = slice_bits('quadrant_high', z_in, angle_bits - 1, angle_bits - 1, 240, 600)
    second = slice_bits('quadrant_low', z_in, angle_bits - 2, angle_bits - 2, 240, 720)
    flip_node = g.node('quadrant_flip', 'logicalXor', [top, second], fmt(1, 0, False), 480, 600)
    flip = (flip_node[0], 'dout_0', fmt(1, 0, False))
    folded = []
    for name, source, row in (('x', x_in, 0), ('y', y_in, 300)):
        extended = wrap(f'{name}_extend', source, data, 240, row)
        negated = g.node(f'{name}_negate', 'negate', [extended], fmt(xw + 1, 0, True), 480, row)
        negated = wrap(f'{name}_negate_wrap', negated, data, 720, row)
        selected = mux(f'{name}_fold', flip, negated, extended, data, 960, row)
        folded.append(g.delay(f'{name}_0', selected, 1, 1200, row))
    residual = slice_bits('angle_residual', z_in, zw - 1, 0, 480, 840)
    x_val, y_val, z_val = folded[0], folded[1], g.delay('angle_0', residual, 1, 1200, 840)

    for i in range(stages):
        col = 1440 + 1200 * i
        negative = slice_bits(f'stage_{i}_negative', z_val, zw - 1, zw - 1, col, 840)
        x_shifted, y_shifted = x_val, y_val
        if i:
            for label, source in (('x', x_val), ('y', y_val)):
                node = g.node(f'stage_{i}_{label}_shift', 'bitShiftRight', [source], data, col, 0 if label == 'x' else 300,
                              {'amount': i, 'arithmetic': True})
                if label == 'x':
                    x_shifted = (node[0], 'dout_0', data)
                else:
                    y_shifted = (node[0], 'dout_0', data)
        results = []
        for label, base, other, row in (('x', x_val, y_shifted, 0), ('y', y_val, x_shifted, 300)):
            wide = fmt(xw + 1, 0, True)
            add = g.node(f'stage_{i}_{label}_add', 'adder', [base, other], wide, col + 240, row)
            sub = g.node(f'stage_{i}_{label}_sub', 'subtractor', [base, other], wide, col + 240, row + 120)
            # Rotation by a positive residual angle: x -= y>>i, y += x>>i; negative reverses both.
            when_negative, when_positive = (sub, add) if label == 'y' else (add, sub)
            chosen = mux(f'stage_{i}_{label}_select', negative, when_negative, when_positive, wide, col + 480, row)
            results.append(g.delay(f'stage_{i}_{label}', wrap(f'stage_{i}_{label}_wrap', chosen, data, col + 720, row),
                                   1, col + 960, row))
        constant = g.node(f'stage_{i}_constant', 'constant', [], phase, col, 960, {'value': constants[i]})
        z_wide = fmt(zw + 1, 0, False)
        z_add = g.node(f'stage_{i}_z_add', 'adder', [z_val, constant], z_wide, col + 240, 840)
        z_sub = g.node(f'stage_{i}_z_sub', 'subtractor', [z_val, constant], z_wide, col + 240, 960)
        z_add = slice_bits(f'stage_{i}_z_add_low', z_add, zw - 1, 0, col + 480, 840)
        z_sub = slice_bits(f'stage_{i}_z_sub_low', z_sub, zw - 1, 0, col + 480, 960)
        z_next = mux(f'stage_{i}_z_select', negative, z_add, z_sub, phase, col + 720, 840)
        x_val, y_val, z_val = results[0], results[1], g.delay(f'stage_{i}_z', z_next, 1, col + 960, 840)

    end = 1440 + 1200 * stages
    for label, source, row in (('x', x_val, 0), ('y', y_val, 300)):
        shifted = g.node(f'{label}_drop_guard', 'bitShiftRight', [source], data, end, row, {'amount': 1, 'arithmetic': True})
        narrowed = wrap(f'{label}_out_wrap', (shifted[0], 'dout_0', data), fmt(width, 0, True), end + 240, row)
        g.output(narrowed, f'{label}_out', end + 480, row)
    g.output(z_val, 'angle_residual_out', end + 480, 840)
    return g.module()


# --- Single-pole IIR averager ------------------------------------------------------------

def validate_iir_average_parameters(p):
    if p['outputWidth'] < p['width']:
        raise ValueError('outputWidth must be at least width')
    if p['lgAlpha'] >= p['outputWidth']:
        raise ValueError('lgAlpha must be smaller than outputWidth')


def iir_average_summary(p, candidate):
    return {'latency': 0, 'initiationInterval': 1, 'alpha': 2.0 ** -p['lgAlpha'],
            'timeConstantSamples': 2.0 ** p['lgAlpha'], 'fractionBits': p['outputWidth'] - p['width'],
            'nodeCount': len(candidate['graph']['nodes'])}


def build_iir_average_graph(p):
    """``avg[n] = avg[n-1] + ((x[n] - avg[n-1]) >>> lgAlpha)`` in ``outputWidth``-bit state.

    The input is scaled by ``2**(outputWidth - width)`` so the average keeps
    ``outputWidth - width`` extra fraction bits. The difference is shifted with an
    arithmetic right shift (floor), which rounds the update toward minus infinity;
    the accumulator then adds it to its own previous value. State starts at zero.

    Input is signed. Unsigned data scaled into a signed state word would overflow
    at full scale, so convert or offset it first.
    """
    g = GraphBuilder('iir_average', 'Generated single-pole IIR averager', 'IIR')
    width, out_w, lg = p['width'], p['outputWidth'], p['lgAlpha']
    frac = out_w - width
    state_shape = fmt(out_w, frac, True)
    x = g.node('x', 'inPort', [], fmt(width, 0, True), 0, 0)
    aligned = g.node('align', 'quantize', [x], state_shape, 240, 0, {'rounding': 'floor', 'overflow': 'wrap'},
                     outputs=[('dout_0', state_shape), ('overflow', fmt(1, 0, False))])
    aligned = (aligned[0], 'dout_0', state_shape)
    # The accumulator is created first in the node list so the feedback edge can name it.
    wide = fmt(out_w + 1, frac, True)
    difference_id, shift_id, wrap_id, avg_id = 'difference', 'step', 'step_wrap', 'average'
    average = (avg_id, 'dout_0', state_shape)
    difference = g.node(difference_id, 'subtractor', [aligned, average], wide, 480, 0)
    step = g.node(shift_id, 'bitShiftRight', [difference], wide, 720, 0, {'amount': lg, 'arithmetic': True}) if lg else difference
    step = (step[0], 'dout_0', wide)
    wrapped = g.node(wrap_id, 'quantize', [step], state_shape, 960, 0, {'rounding': 'floor', 'overflow': 'wrap'},
                     outputs=[('dout_0', state_shape), ('overflow', fmt(1, 0, False))])
    wrapped = (wrapped[0], 'dout_0', state_shape)
    g.node(avg_id, 'accumulator', [wrapped], state_shape, 1200, 0,
           {'initialValue': 0, 'useClockEnable': False, 'useLocalReset': False})
    g.output(average, 'y', 1440, 0)
    return g.module()


# --- Halfband FIR ----------------------------------------------------------------------

def kaiser_beta(attenuation_db):
    """Kaiser's empirical window shape for a target stopband attenuation."""
    if attenuation_db > 50:
        return 0.1102 * (attenuation_db - 8.7)
    if attenuation_db >= 21:
        return 0.5842 * (attenuation_db - 21) ** 0.4 + 0.07886 * (attenuation_db - 21)
    return 0.0


def halfband_coefficients(taps, beta):
    """Kaiser-windowed halfband prototype: centre 0.5, every other tap exactly zero.

    ``h[n] = sinc(n/2)/2 * w[n]`` is zero at every non-zero even offset ``n`` because
    ``sin(pi*n/2) = 0``. Zeros are forced to exactly 0.0 so quantization keeps them.
    """
    import numpy as np
    centre = (taps - 1) // 2
    offsets = np.arange(taps) - centre
    h = 0.5 * np.sinc(offsets / 2.0) * np.kaiser(taps, beta)
    h[offsets % 2 == 0] = 0.0
    h[centre] = 0.5
    return h


def validate_halfband_parameters(p):
    if p['taps'] % 4 != 3:
        raise ValueError('Halfband taps must be 4k + 3 (7, 11, 15, ...)')
    validate_fir_parameters(halfband_fir_parameters(p))


def halfband_fir_parameters(p):
    h = halfband_coefficients(p['taps'], kaiser_beta(p['stopbandDb']))
    return {'coefficients': ','.join(format(float(v), '.17f') for v in h),
            'coefficientWidth': p['coefficientWidth'], 'coefficientFractionBits': p['coefficientWidth'] - 2,
            'width': p['width'], 'fractionBits': p['fractionBits'], 'complexInput': p['complexInput'],
            'outputWidth': p['width'], 'outputFractionBits': p['fractionBits'],
            'preAddRegisters': p['preAddRegisters'], 'productRegisters': p['productRegisters'],
            'sumRegisters': p['sumRegisters'], 'outputRegisters': p['outputRegisters'],
            'rounding': p['rounding'], 'overflow': p['overflow']}


def halfband_summary(p, candidate):
    summary = fir_summary(halfband_fir_parameters(p), candidate)
    zero_taps = sum(1 for c in summary['quantizedCoefficientIntegers'] if int(c) == 0)
    return {**summary, 'zeroTaps': zero_taps, 'beta': kaiser_beta(p['stopbandDb']), 'gain': 1.0}


def build_halfband_graph(p):
    """Inspectable halfband FIR: the verified FIR graph with halfband coefficients."""
    module = build_fir_graph(halfband_fir_parameters(p))
    module.update({'name': 'halfband_filter', 'description': 'Configurable inspectable halfband FIR', 'icon': 'Halfband'})
    return module


# --- LFSR scrambler --------------------------------------------------------------------

def validate_lfsr_scrambler_parameters(p):
    width = p['lfsrWidth']
    if not (0 <= p['tapA'] < width and 0 <= p['tapB'] < width) or p['tapA'] == p['tapB']:
        raise ValueError('tapA and tapB must be distinct bit indices inside the register')
    if not 0 <= p['init'] < (1 << width):
        raise ValueError('init must fit in lfsrWidth bits')
    if p['init'] == 0:
        raise ValueError('An all-zero LFSR state never changes; choose a non-zero init')


def lfsr_scrambler_equations(p):
    """Per-bit GF(2) equations, as sets of current-state bit indices.

    Returns ``(keystream, next_state)``: ``keystream[i]`` is the feedback bit produced
    while consuming data bit ``i`` (MSB first), and ``next_state[j]`` is state bit ``j``
    after all ``dataWidth`` steps. One step is ``s <- (s << 1) | (s[tapA] ^ s[tapB])``.
    """
    state = [frozenset([j]) for j in range(p['lfsrWidth'])]
    keystream = []
    for _ in range(p['dataWidth']):
        feedback = state[p['tapA']] ^ state[p['tapB']]
        keystream.append(feedback)
        state = [feedback] + state[:-1]
    return keystream, state


def lfsr_scrambler_summary(p, candidate):
    keystream, next_state = lfsr_scrambler_equations(p)
    return {'latency': 1, 'initiationInterval': 1, 'lfsrWidth': p['lfsrWidth'], 'dataWidth': p['dataWidth'],
            'keystreamTerms': [sorted(s) for s in keystream], 'nodeCount': len(candidate['graph']['nodes'])}


def build_lfsr_scrambler_graph(p):
    """Frame-synchronous additive scrambler built from one explicit LFSR step per data bit.

    Each step is the textbook Fibonacci update ``s <- (s << 1) | (s[tapA] ^ s[tapB])``: two bit
    slices, one XOR for the feedback bit, one slice for the shifted-up bits and one concat. The
    steps are cascaded ``dataWidth`` times, so the graph reads like the hardware loop. The feedback
    bit of step ``i`` is keystream bit ``i`` (MSB first); ``y = data ^ keystream``. The state
    advances to the last step's output on ``valid`` and reloads ``init`` after a ``last`` word.

    Defaults are the DVB-S2 baseband scrambler (x^15 + x^14 + 1, 8-bit words).
    ``valid`` gates the state and data registers; ``valid_out`` is the registered valid.
    """
    g = GraphBuilder('lfsr_scrambler', 'Generated LFSR scrambler', 'Scrambler')
    width, w = p['lfsrWidth'], p['dataWidth']
    bit, word, state_shape = fmt(1, 0, False), fmt(w, 0, False), fmt(width, 0, False)
    data = g.node('data', 'inPort', [], word, 0, 0)
    valid = g.node('valid', 'inPort', [], bit, 0, 200)
    last = g.node('last', 'inPort', [], bit, 0, 400)
    state = ('state', 'dout_0', state_shape)  # the register is created last; edges refer to it by id

    def one_bit(id, source, index, x, y):
        node = g.node(id, 'bitSlice', [source], bit, x, y, {'hi': index, 'lo': index})
        return (node[0], 'dout_0', bit)

    current, feedbacks = state, []
    for i in range(w):
        x0, y0 = 240 + 720 * i, 600
        tap_a = one_bit(f'step_{i}_tap_a', current, p['tapA'], x0, y0)
        tap_b = one_bit(f'step_{i}_tap_b', current, p['tapB'], x0, y0 + 120)
        feedback = g.node(f'step_{i}_feedback', 'logicalXor', [tap_a, tap_b], bit, x0 + 240, y0)
        feedback = (feedback[0], 'dout_0', bit)
        upper = fmt(width - 1, 0, False)
        kept = g.node(f'step_{i}_shift', 'bitSlice', [current], upper, x0 + 240, y0 + 120,
                      {'hi': width - 2, 'lo': 0})
        kept = (kept[0], 'dout_0', upper)
        advanced = g.node(f'step_{i}_state', 'bitConcat', [kept, feedback], state_shape, x0 + 480, y0, {'numInputs': 2})
        current = (advanced[0], 'dout_0', state_shape)
        feedbacks.append(feedback)

    # Keystream word: bit (w-1-i) is step i's feedback. bitConcat's din_0 is the MSB.
    x = 240 + 720 * w
    if w > 16:  # bitConcat takes at most 16 inputs, so join 16-bit fields first.
        groups = [feedbacks[i:i + 16] for i in range(0, w, 16)]
        feedbacks = [group[0] if len(group) == 1 else
                     g.node(f'keystream_{i}', 'bitConcat', group, fmt(len(group), 0, False), x, 120 * (i + 1),
                            {'numInputs': len(group)}) for i, group in enumerate(groups)]
    keystream = feedbacks[0] if w == 1 else g.node('keystream', 'bitConcat', feedbacks, word, x, 0,
                                                   {'numInputs': len(feedbacks)})
    keystream = (keystream[0], 'dout_0', word)
    scrambled = g.node('scramble', 'logicalXor', [data, keystream], word, 480 + 720 * w, 0)
    scrambled = (scrambled[0], 'dout_0', word)

    end = 480 + 720 * w
    init = g.node('init', 'constant', [], state_shape, end, 400, {'value': p['init']})
    reload = g.node('frame_reload', 'mux2', [last, init, current], state_shape, end + 240, 400, input_names=['sel', 'din_0', 'din_1'])
    reload = (reload[0], 'dout_0', state_shape)
    g.node('state', 'delay', [reload, valid], state_shape, end + 480, 400,
           {'delay': 1, 'initialValue': p['init'], 'useClockEnable': True, 'useLocalReset': False},
           input_names=['din_0', 'enable'])
    out = g.node('data_register', 'delay', [scrambled, valid], word, end + 480, 0,
                 {'delay': 1, 'initialValue': 0, 'useClockEnable': True, 'useLocalReset': False},
                 input_names=['din_0', 'enable'])
    valid_out = g.delay('valid_register', valid, 1, end + 480, 200)
    accepted_last = g.node('accepted_last', 'logicalAnd', [valid, last], bit, end + 240, 600)
    last_out = g.delay('last_register', (accepted_last[0], 'dout_0', bit), 1, end + 480, 600)
    g.output((out[0], 'dout_0', word), 'y', end + 720, 0)
    g.output(valid_out, 'valid_out', end + 720, 200)
    g.output(last_out, 'last_out', end + 720, 600)
    g.output(state, 'lfsr', end + 720, 400)
    return g.module()


# --- DDS synthesizer ----------------------------------------------------------------------

def dds_sine_table(phase_width, amplitude_width):
    """Quarter-wave sine table: ``round(peak * sin(pi/2 * i / N))``, ``N = 2**(phase_width - 2)``."""
    from math import floor, pi, sin
    count, peak = 1 << (phase_width - 2), (1 << (amplitude_width - 1)) - 1
    return [int(floor(peak * sin(pi / 2 * i / count) + 0.5)) for i in range(count)]


def validate_dds_parameters(p):
    if p['phaseWidth'] > p['ftwWidth']:
        raise ValueError('phaseWidth must not exceed ftwWidth')


def dds_summary(p, candidate):
    return {'latency': 3, 'initiationInterval': 1, 'phaseWidth': p['phaseWidth'],
            'amplitudeWidth': p['amplitudeWidth'], 'tableLength': 1 << (p['phaseWidth'] - 2),
            'frequencyResolutionBits': p['ftwWidth'], 'nodeCount': len(candidate['graph']['nodes'])}


def build_dds_synthesizer_graph(p):
    """Phase-accumulator DDS with a quarter-wave sine ROM, from ordinary primitives.

    ``ftw`` accumulates into a ``ftwWidth``-bit register; its top ``phaseWidth`` bits plus the
    ``phase_offset`` input form the registered phase. Phase bits ``[W-1:W-2]`` select the
    quadrant: the low bits address the ROM directly in quadrants 1 and 3 and as ``2**(W-2) - low``
    in 2 and 4, where an exact quadrant boundary instead returns the peak. Two further registers
    follow the ROM, and quadrants 3 and 4 output the negated value. ``phase`` is the registered phase.
    """
    g = GraphBuilder('dds_synthesizer', 'Generated DDS synthesizer', 'DDS')
    ftw_w, pw, aw = p['ftwWidth'], p['phaseWidth'], p['amplitudeWidth']
    bit, phase_shape, low_shape = fmt(1, 0, False), fmt(pw, 0, False), fmt(pw - 2, 0, False)
    ampl = fmt(aw, 0, True)
    peak = (1 << (aw - 1)) - 1

    def slice_bits(id, source, hi, lo, x, y):
        shape = fmt(hi - lo + 1, 0, False)
        node = g.node(id, 'bitSlice', [source], shape, x, y, {'hi': hi, 'lo': lo})
        return (node[0], 'dout_0', shape)

    def mux(id, select, when_one, when_zero, shape, x, y):
        node = g.node(id, 'mux2', [select, when_one, when_zero], shape, x, y, input_names=['sel', 'din_0', 'din_1'])
        return (node[0], 'dout_0', shape)

    def wrap(id, source, shape, x, y):
        node = g.node(id, 'quantize', [source], shape, x, y, {'rounding': 'floor', 'overflow': 'wrap'},
                      outputs=[('dout_0', shape), ('overflow', fmt(1, 0, False))])
        return (node[0], 'dout_0', shape)

    ftw = g.node('ftw', 'inPort', [], fmt(ftw_w, 0, False), 0, 0)
    offset = g.node('phase_offset', 'inPort', [], phase_shape, 0, 200)

    accumulator = g.node('ftw_accumulator', 'accumulator', [ftw], fmt(ftw_w, 0, False), 240, 0,
                         {'initialValue': 0, 'useClockEnable': False, 'useLocalReset': False})
    top = slice_bits('accumulator_top', accumulator, ftw_w - 1, ftw_w - pw, 480, 0)
    total = g.node('phase_sum', 'adder', [top, offset], fmt(pw + 1, 0, False), 720, 0)
    total = slice_bits('phase_sum_low', (total[0], 'dout_0', fmt(pw + 1, 0, False)), pw - 1, 0, 960, 0)
    phase = g.delay('phase', total, 1, 1200, 0)

    mirror = slice_bits('quadrant_mirror', phase, pw - 2, pw - 2, 1440, 200)    # quadrants 2 and 4
    negative = slice_bits('quadrant_negative', phase, pw - 1, pw - 1, 1440, 320)  # quadrants 3 and 4
    low = slice_bits('phase_low', phase, pw - 3, 0, 1440, 0)
    top_of_range = g.node('range_top', 'constant', [], fmt(pw - 1, 0, False), 1440, 440, {'value': 1 << (pw - 2)})
    reflected = g.node('reflect', 'subtractor', [top_of_range, low], fmt(pw, 0, False), 1680, 0)
    reflected = slice_bits('reflect_low', (reflected[0], 'dout_0', fmt(pw, 0, False)), pw - 3, 0, 1920, 0)
    address = mux('rom_address', mirror, reflected, low, low_shape, 2160, 0)
    rom = g.node('sine_rom', 'rom', [address], ampl, 2400, 0,
                 {'words': ','.join(map(str, dds_sine_table(pw, aw)))})

    zero = g.node('zero', 'constant', [], low_shape, 1680, 440, {'value': 0})
    at_boundary = g.node('low_is_zero', 'compare', [low, zero], bit, 1920, 440, {'operation': 'eq'})
    special = g.node('peak_case', 'logicalAnd', [mirror, (at_boundary[0], 'dout_0', bit)], bit, 2160, 440)
    special_aligned = g.delay('peak_case_aligned', (special[0], 'dout_0', bit), 1, 2400, 440)
    peak_value = g.node('peak', 'constant', [], ampl, 2400, 560, {'value': peak})
    lut_out = mux('lut_out', special_aligned, peak_value, (rom[0], 'dout_0', ampl), ampl, 2640, 0)

    positive = g.delay('lut_out_delay', lut_out, 1, 2880, 0)
    flipped = g.node('negate', 'negate', [lut_out], fmt(aw + 1, 0, True), 2880, 120)
    flipped = wrap('negate_wrap', (flipped[0], 'dout_0', fmt(aw + 1, 0, True)), ampl, 3120, 120)
    flipped = g.delay('lut_out_negated', flipped, 1, 3360, 120)
    sign = g.delay('quadrant_negative_delayed', negative, 2, 2640, 320)
    output = mux('amplitude', sign, flipped, positive, ampl, 3600, 0)

    g.output(output, 'ampl', 3840, 0)
    g.output(phase, 'phase_out', 3840, 200)
    return g.module()


# --- NCO waveform generator --------------------------------------------------------------

def waveform_tables(table_bits, amplitude_width):
    """Full-wave sine and cosine tables: ``round(peak * sin/cos(2*pi*i/N))`` with ``N = 2**table_bits``."""
    from math import cos, floor, pi, sin
    count, peak = 1 << table_bits, (1 << (amplitude_width - 1)) - 1
    rounded = lambda x: int(floor(x + 0.5))
    return ([rounded(peak * sin(2 * pi * i / count)) for i in range(count)],
            [rounded(peak * cos(2 * pi * i / count)) for i in range(count)])


def validate_waveform_parameters(p):
    if p['tableBits'] > p['accumulatorWidth']:
        raise ValueError('tableBits must not exceed accumulatorWidth')


def waveform_summary(p, candidate):
    return {'latency': 1, 'initiationInterval': 1, 'tableLength': 1 << p['tableBits'],
            'amplitudeWidth': p['amplitudeWidth'], 'nodeCount': len(candidate['graph']['nodes'])}


def build_waveform_generator_graph(p):
    """Numerically controlled oscillator with sine, cosine, square and sawtooth outputs.

    ``phase_inc`` accumulates into an ``accumulatorWidth``-bit phase while ``en`` is high. The
    top ``tableBits`` bits address two full-wave ROMs (sine and cosine). The ROM outputs and a
    copy of the address advance on the same clock enable, so all four outputs describe the same
    phase one enabled edge after the accumulator sampled it. Square is full-scale positive for
    the first half cycle of phase and full-scale negative for the second; sawtooth is the raw address.
    """
    g = GraphBuilder('waveform_generator', 'Generated NCO waveform generator', 'NCO')
    acc_w, bits, aw = p['accumulatorWidth'], p['tableBits'], p['amplitudeWidth']
    bit, addr_shape, ampl = fmt(1, 0, False), fmt(bits, 0, False), fmt(aw, 0, True)
    enable = g.node('en', 'inPort', [], bit, 0, 0)
    increment = g.node('phase_inc', 'inPort', [], fmt(acc_w, 0, False), 0, 200)

    phase = g.node('phase_accumulator', 'accumulator', [increment, enable], fmt(acc_w, 0, False), 240, 100,
                   {'initialValue': 0, 'useClockEnable': True, 'useLocalReset': False}, input_names=['din_0', 'enable'])
    address = g.node('table_address', 'bitSlice', [phase], addr_shape, 480, 100, {'hi': acc_w - 1, 'lo': acc_w - bits})
    address = (address[0], 'dout_0', addr_shape)

    sine_words, cosine_words = waveform_tables(bits, aw)
    for index, (name, words) in enumerate((('sine', sine_words), ('cosine', cosine_words))):
        rom = g.node(f'{name}_rom', 'rom', [address, enable], ampl, 720, 300 * index,
                     {'words': ','.join(map(str, words)), 'useClockEnable': True}, input_names=['din_0', 'enable'])
        g.output((rom[0], 'dout_0', ampl), name, 960, 300 * index)

    registered = g.node('address_register', 'delay', [address, enable], addr_shape, 720, 600,
                        {'delay': 1, 'initialValue': 0, 'useClockEnable': True, 'useLocalReset': False},
                        input_names=['din_0', 'enable'])
    registered = (registered[0], 'dout_0', addr_shape)
    half = g.node('half_cycle', 'bitSlice', [registered], bit, 960, 600, {'hi': bits - 1, 'lo': bits - 1})
    high = g.node('square_high', 'constant', [], ampl, 960, 720, {'value': (1 << (aw - 1)) - 1})
    low = g.node('square_low', 'constant', [], ampl, 960, 800, {'value': -(1 << (aw - 1))})
    square = g.node('square_select', 'mux2', [half, high, low], ampl, 1200, 600, input_names=['sel', 'din_0', 'din_1'])
    g.output((square[0], 'dout_0', ampl), 'square', 1440, 600)
    g.output(registered, 'sawtooth', 1440, 720)
    return g.module()


# --- Quadrature oscillator (coupled recursive form) ---------------------------------------------

def quadrature_constants(p):
    """Fixed-point rotation constants ``cos(a)`` and ``sin(a)``, ``a = 2*pi/samplesPerCycle``.

    Rounds to nearest, ties away from zero, like VHDL's ``integer(real)``.
    """
    from math import cos, floor, pi, sin
    scale = 1 << (p['amplitudeBits'] - 1)
    away = lambda x: int(floor(abs(x) + 0.5)) * (1 if x >= 0 else -1)
    angle = 2 * pi / p['samplesPerCycle']
    return away(cos(angle) * scale), away(sin(angle) * scale)


def validate_quadrature_parameters(p):
    limit = (1 << (p['amplitudeBits'] - 1)) - 1
    if not 0 < p['amplitudeValue'] <= limit:
        raise ValueError('amplitudeValue must be positive and below full scale')
    cosine, sine = quadrature_constants(p)
    if cosine > limit or sine > limit:
        raise ValueError('cos(a) rounds to full scale and does not fit amplitudeBits; use fewer samples per cycle or more bits')


def quadrature_summary(p, candidate):
    cosine, sine = quadrature_constants(p)
    return {'latency': 1, 'initiationInterval': 1, 'cosineConstant': cosine, 'sineConstant': sine,
            'nodeCount': len(candidate['graph']['nodes'])}


def build_quadrature_oscillator_graph(p):
    """Recursive sine/cosine oscillator: each enabled clock rotates ``(cos, sin)`` by a fixed angle.

    ``sin' = S*cos + C*sin`` and ``cos' = C*cos - S*sin`` in ``2*amplitudeBits`` arithmetic, keeping
    bits ``[2B-2 : B-1]``. The cosine register is re-seeded with ``amplitudeValue`` whenever the next sine
    turns non-negative while the current sine is negative; that resynchronization is independent
    of the enable. State starts at ``sin = 0``, ``cos = amplitudeValue``. There is no saturation.
    """
    g = GraphBuilder('quadrature_oscillator', 'Generated quadrature oscillator', 'OSC')
    ab = p['amplitudeBits']
    bit, signed_b, wide = fmt(1, 0, False), fmt(ab, 0, True), fmt(2 * ab, 0, True)
    cosine_const, sine_const = quadrature_constants(p)
    enable = g.node('en', 'inPort', [], bit, 0, 0)

    sine_reg = ('sine_register', 'dout_0', signed_b)       # registers are created last; edges refer to them by id
    cosine_reg = ('cosine_register', 'dout_0', signed_b)

    c_const = g.node('cos_constant', 'constant', [], signed_b, 0, 200, {'value': cosine_const})
    s_const = g.node('sin_constant', 'constant', [], signed_b, 0, 320, {'value': sine_const})

    def product(id, a, b, x, y):
        node = g.node(id, 'multiplier', [a, b], wide, x, y)
        return (node[0], 'dout_0', wide)

    def wrap(id, source, shape, x, y):
        node = g.node(id, 'quantize', [source], shape, x, y, {'rounding': 'floor', 'overflow': 'wrap'},
                      outputs=[('dout_0', shape), ('overflow', fmt(1, 0, False))])
        return (node[0], 'dout_0', shape)

    s_cos = product('sin_const_x_cosine', s_const, cosine_reg, 240, 200)
    c_sin = product('cos_const_x_sine', c_const, sine_reg, 240, 320)
    c_cos = product('cos_const_x_cosine', c_const, cosine_reg, 240, 440)
    s_sin = product('sin_const_x_sine', s_const, sine_reg, 240, 560)

    s_sum = g.node('sine_sum', 'adder', [s_cos, c_sin], fmt(2 * ab + 1, 0, True), 480, 260)
    c_sum = g.node('cosine_difference', 'subtractor', [c_cos, s_sin], fmt(2 * ab + 1, 0, True), 480, 500)
    s_sop = wrap('sine_sop', (s_sum[0], 'dout_0', fmt(2 * ab + 1, 0, True)), wide, 720, 260)
    c_sop = wrap('cosine_sop', (c_sum[0], 'dout_0', fmt(2 * ab + 1, 0, True)), wide, 720, 500)

    def upper_half(id, source, x, y):
        raw = g.node(f'{id}_bits', 'bitSlice', [source], fmt(ab, 0, False), x, y, {'hi': 2 * ab - 2, 'lo': ab - 1})
        return wrap(id, (raw[0], 'dout_0', fmt(ab, 0, False)), signed_b, x + 240, y)

    sine_next = upper_half('sine_next', s_sop, 960, 260)
    cosine_next = upper_half('cosine_next', c_sop, 960, 500)

    sine_state = g.node('sine_register', 'delay', [sine_next, enable], signed_b, 1440, 260,
                        {'delay': 1, 'initialValue': 0, 'useClockEnable': True, 'useLocalReset': False},
                        input_names=['din_0', 'enable'])

    sine_goes_nonnegative = g.node('next_sine_sign', 'bitSlice', [s_sop], bit, 960, 700, {'hi': 2 * ab - 2, 'lo': 2 * ab - 2})
    sine_was_negative = g.node('sine_sign', 'bitSlice', [sine_reg], bit, 960, 820, {'hi': ab - 1, 'lo': ab - 1})
    positive_next = g.node('next_sine_nonnegative', 'logicalNot', [(sine_goes_nonnegative[0], 'dout_0', bit)], bit, 1200, 700)
    resync = g.node('resync', 'logicalAnd', [(positive_next[0], 'dout_0', bit), (sine_was_negative[0], 'dout_0', bit)], bit, 1440, 760)
    reseed = g.node('amplitude_value', 'constant', [], signed_b, 1440, 900, {'value': p['amplitudeValue']})

    held = g.node('cosine_hold', 'mux2', [enable, cosine_next, cosine_reg], signed_b, 1440, 500, input_names=['sel', 'din_0', 'din_1'])
    chosen = g.node('cosine_choice', 'mux2', [(resync[0], 'dout_0', bit), reseed, (held[0], 'dout_0', signed_b)], signed_b, 1680, 560,
                    input_names=['sel', 'din_0', 'din_1'])
    g.node('cosine_register', 'delay', [(chosen[0], 'dout_0', signed_b)], signed_b, 1920, 560,
           {'delay': 1, 'initialValue': p['amplitudeValue'], 'useClockEnable': False, 'useLocalReset': False})

    g.output(sine_reg, 'sine', 2160, 260)
    g.output(cosine_reg, 'cosine', 2160, 560)
    return g.module()


# --- Programmable parallel FIR (runtime coefficients, clock-enabled) ----------------------

def validate_parallel_fir_parameters(p):
    if p['order'] < 1:
        raise ValueError('FIR order must be at least 1')


def parallel_fir_taps(p):
    return p['order'] + 1


def parallel_fir_stages(p):
    return max(1, (parallel_fir_taps(p) - 1).bit_length())


def parallel_fir_widths(p):
    product = p['coefficientBits'] + p['dataBits']
    return product, product + parallel_fir_stages(p)


def parallel_fir_summary(p, candidate):
    product, out = parallel_fir_widths(p)
    return {'latency': parallel_fir_stages(p), 'initiationInterval': 1, 'tapCount': parallel_fir_taps(p),
            'productWidth': product, 'outputWidth': out, 'addStages': parallel_fir_stages(p),
            'multiplierNodes': parallel_fir_taps(p), 'nodeCount': len(candidate['graph']['nodes'])}


def build_parallel_fir_graph(p):
    """Direct-form FIR whose coefficients are input ports and whose registers share one enable.

    ``data`` shifts down a chain of enable-gated delays. Each tap multiplies its delayed sample by
    its coefficient port ``k<i>`` into an enable-gated product register. A pipelined binary adder tree
    sums the products (zero-padded to a power of two); every stage carries a growing word, so the
    result is lossless: ``coefficientBits + dataBits + ceil(log2(taps))`` bits. A stage only advances
    when the enable, delayed by that stage's depth in the tree, is high, and ``valid_out`` is the
    enable delayed by the tree depth. With ``signed`` false (the default) all arithmetic is unsigned.
    """
    g = GraphBuilder('fir_parallel', 'Generated programmable parallel FIR', 'FIR')
    taps, stages = parallel_fir_taps(p), parallel_fir_stages(p)
    signed, cbits, dbits = p['signed'], p['coefficientBits'], p['dataBits']
    bit = fmt(1, 0, False)
    data_shape = fmt(dbits, 0, signed)
    data = g.node('data_in', 'inPort', [], data_shape, 0, 0)
    enable = g.node('enable', 'inPort', [], bit, 0, 200)
    coefficients = [g.node(f'k{i}', 'inPort', [], fmt(cbits, 0, signed), 0, 400 + 120 * i) for i in range(taps)]

    def gated(id, source, x, y):
        node = g.node(id, 'delay', [source, enable], source[2], x, y,
                      {'delay': 1, 'initialValue': 0, 'useClockEnable': True, 'useLocalReset': False},
                      input_names=['din_0', 'enable'])
        return (node[0], 'dout_0', source[2])

    history = [data]
    for i in range(1, taps):
        history.append(gated(f'data_d{i}', history[-1], 240 * i, 0))
    product_shape = fmt(cbits + dbits, 0, signed)
    level = []
    for i in range(taps):
        product = g.node(f'product_{i}', 'multiplier', [history[i], coefficients[i]], product_shape, 240 * i, 200)
        level.append(gated(f'product_reg_{i}', (product[0], 'dout_0', product_shape), 240 * i, 400))

    # Valid pipeline: valid_d0 is the enable, valid_d<s> is that enable delayed s clocks (no gating).
    valid = [enable]
    for s in range(1, stages + 1):
        valid.append(g.delay(f'valid_d{s}', valid[-1], 1, 240 * s, 200 + 100 * s))
    width = cbits + dbits
    zero = None
    for stage in range(stages):                      # stage 0 is the first adder level
        width += 1
        if len(level) % 2:
            if zero is None:
                zero = g.node('zero', 'constant', [], fmt(cbits + dbits, 0, signed), 0, 300, {'value': 0})
            level.append((zero[0], 'dout_0', zero[2]))
        shape, nxt = fmt(width, 0, signed), []
        for j in range(0, len(level), 2):
            total = g.node(f'sum_{stage}_{j // 2}', 'adder', [level[j], level[j + 1]], shape,
                           240 * j, 700 + 240 * stage)
            node = g.node(f'sum_reg_{stage}_{j // 2}', 'delay', [(total[0], 'dout_0', shape), valid[stage]], shape,
                          240 * j + 120, 700 + 240 * stage,
                          {'delay': 1, 'initialValue': 0, 'useClockEnable': True, 'useLocalReset': False},
                          input_names=['din_0', 'enable'])
            nxt.append((node[0], 'dout_0', shape))
        level = nxt
    g.output(level[0], 'data_out', 240 * taps + 240, 700)
    g.output(valid[stages], 'valid_out', 240 * taps + 240, 900)
    return g.module()
