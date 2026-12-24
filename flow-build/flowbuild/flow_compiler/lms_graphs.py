"""Parameterizable real-valued LMS adaptive filter built from ordinary primitives (book eqs. 2.33-2.35).

One sample per enabled clock: ``x`` and ``d`` are registered on entry and the history is a chain of enable-gated delays, ``y`` is a multiplier array and
adder tree, ``e = d - y``, and every tap has its own update ``w_k += mu * e * x_k`` into an enable-gated, saturating weight
register. ``mu = 2**-muShift``. The ``lms`` variant uses a multiplier per tap for the update; ``sign_error``,
``sign_data`` and ``sign_sign`` replace one or both factors by their sign and need no (or fewer) multipliers.
Data ports are raw integers (the binary point is the ``dataFraction`` parameter). Arithmetic equals ``lms_model.lms_model`` bit for bit. ``y``, ``e`` and the weights ``w0...`` are outputs for the
same sample. The exposed weights are those used to form ``y``. In delayed LMS, the update
after sample n uses the gradient computed for sample n - gradientDelay. Stalls freeze both paths.
"""
from flow_compiler.dsp_graphs import GraphBuilder, fmt
from flow_compiler.graph_dsl import Dsl
from flow_compiler.lms_model import update_shift, nlms_formats
from flow_compiler.arithmetic_graphs import restoring_divide


def validate_lms_parameters(p):
    if p['complex'] and p['variant'] not in ('lms', 'nlms'):
        raise ValueError('complex LMS supports the lms and nlms variants')
    dw, _ = nlms_formats(p['taps'], p['dataBits'], p['normPrecision'], complex_data=p['complex'])
    if p['variant'] == 'nlms' and p['epsilonBits'] >= dw - 1:
        raise ValueError('epsilonBits must be smaller than the energy width (%d)' % (dw - 1))
    fx = p['dataBits'] - 1 if p['dataFraction'] < 0 else p['dataFraction']
    wf = p['weightBits'] - 2 if p['weightFraction'] < 0 else p['weightFraction']
    if fx >= p['dataBits'] or wf >= p['weightBits']:
        raise ValueError('fraction bits must be smaller than the word width')
    if p['variant'] == 'sign_sign' and p['muShift'] > wf:
        raise ValueError('sign_sign needs muShift <= weight fraction bits')
    if p['initialWeights'].strip():
        values = [[int(v) for v in item.split(':')] for item in p['initialWeights'].split(',')]
        if len(values) != p['taps'] or any(len(v) != (2 if p['complex'] else 1) for v in values):
            raise ValueError('initialWeights must list one raw integer per tap (re:im pairs for complex)')


def lms_summary(p, candidate):
    per_tap = 4 if p['complex'] else 1
    multipliers = per_tap * p['taps'] * 2 if p['variant'] in ('lms', 'nlms') else p['taps']
    dw, q = nlms_formats(p['taps'], p['dataBits'], p['normPrecision'], complex_data=p['complex'])
    return {'taps': p['taps'], 'variant': p['variant'], 'complex': p['complex'], 'mu': 2.0 ** -p['muShift'],
            'multipliers': multipliers, 'latency': candidate['graph'].get('dataLatency', 1),
            'gradientDelay': candidate['graph'].get('gradientDelay', 0), 'energyBits': dw if p['variant'] == 'nlms' else 0,
            'normalizerFractionBits': q if p['variant'] == 'nlms' else 0, 'nodeCount': len(candidate['graph']['nodes'])}


def build_lms_graph(p):
    if p['complex']:
        return build_complex_lms_graph(p)
    taps, db, wb = p['taps'], p['dataBits'], p['weightBits']
    fx = db - 1 if p['dataFraction'] < 0 else p['dataFraction']
    wf = wb - 2 if p['weightFraction'] < 0 else p['weightFraction']
    mu_shift, variant, rounding = p['muShift'], p['variant'], p['rounding']
    dw, norm_q = nlms_formats(taps, db, p['normPrecision'])
    shift = update_shift(variant, fx, wf, mu_shift, norm_q)
    initial = [int(v) for v in p['initialWeights'].split(',')] if p['initialWeights'].strip() else [0] * taps
    g = GraphBuilder('lms', 'Generated LMS adaptive filter', 'LMS')
    d = Dsl(g, signed=True, prefix='m_')
    bit = fmt(1, 0, False)

    def port(name, shape):
        g.node(name, 'inPort', [], shape)
        return (name, 'dout_0', shape)

    x = port('x', fmt(db, 0, True))
    desired = port('d', fmt(db, 0, True))
    enable = port('enable', bit)

    def saturate_to(v, width):
        shape = fmt(width, 0, True)
        node = g.node(d.uid('sat'), 'quantize', [v], shape, params={'rounding': 'floor', 'overflow': 'saturate'},
                      outputs=[('dout_0', shape), ('overflow', fmt(1, 0, False))])
        return (node[0], 'dout_0', shape)

    def shift_right(v, amount):
        """v / 2**amount rounded (left shift by zero-padding when amount <= 0); width follows the input."""
        width = v[2]['widthValue']
        if amount <= 0:
            zeros = d.const(0, -amount, False) if amount < 0 else None
            return d.concat([v, zeros], signed=True) if zeros else v
        if rounding == 'half_up' and amount > width:
            return d.const(0, width, True)  # Every value is within half an output step of zero.
        if rounding == 'half_up':
            v = d.add(d.sx(v, width + 1), d.const(1 << (amount - 1), width + 1), width + 1)
            width += 1
        return d.bits(v, width - 1, min(amount, width - 1), True)

    def sign_bit(v):
        return d.bit(v, v[2]['widthValue'] - 1)          # 1 for negative; sgn(0) = +1

    # the weights are registers declared first so the update loop closes through them
    weights = [d.declare(f'w{k}', wb) for k in range(taps)]
    history = [d.declare(f'xh{k}', db) for k in range(taps)]      # xh0 is the registered input sample
    sources = [x] + history[:-1]
    for k in range(taps):
        d.reg(f'xh{k}', sources[k], enable)
    primed = d.declare('primed', 1, signed=False)         # high once a real sample has been registered
    d.reg('primed', d.const(1, 1, False), enable)
    updates = []
    adapt = d.logic('logicalAnd', enable, primed)
    desired_reg = d.declare('dreg', db)
    d.reg('dreg', desired, enable)
    desired = desired_reg

    # y = sum w_k x_k, rounded back to the data format
    products = []
    for k in range(taps):
        shape = fmt(wb + db, 0, True)
        node = g.node(f'tap{k}', 'multiplier', [weights[k], history[k]], shape)
        products.append((node[0], 'dout_0', shape))
    level = products
    while len(level) > 1:
        nxt = []
        for i in range(0, len(level), 2):
            if i + 1 == len(level):
                nxt.append(level[i])
            else:
                width = max(level[i][2]['widthValue'], level[i + 1][2]['widthValue']) + 1
                nxt.append(d.add(level[i], level[i + 1], width))
        level = nxt
    total = level[0]
    y = saturate_to(shift_right(total, wf), db)
    diff = d.sub(desired, y, db + 1)
    e = saturate_to(diff, db)
    e_negative = sign_bit(e)
    if variant == 'nlms':
        gain = normalizer_gain(g, enable, [(x, history[taps - 1])], taps, db, p['epsilonBits'], p['normPrecision'], dw, norm_q, 'n_')
        shape = fmt(db + norm_q + 1, 0, True)
        node = g.node(d.uid('ebar'), 'multiplier', [e, gain], shape)
        e_bar = (node[0], 'dout_0', shape)

    def plus_minus(v, negative, width):
        """+v or -v at ``width`` bits."""
        wide = d.sx(v, width)
        node = g.node(d.uid('neg'), 'negate', [wide], fmt(width + 1, 0, True))
        negated = d.sx((node[0], 'dout_0', fmt(width + 1, 0, True)), width)
        return d.mux(negative, negated, wide)

    for k in range(taps):
        xk = history[k]
        if variant == 'lms':
            shape = fmt(db + db, 0, True)
            node = g.node(f'upd{k}', 'multiplier', [e, xk], shape)
            step = shift_right((node[0], 'dout_0', shape), shift)
        elif variant == 'nlms':
            shape = fmt(db + norm_q + 1 + db, 0, True)
            node = g.node(f'upd{k}', 'multiplier', [e_bar, xk], shape)
            step = shift_right((node[0], 'dout_0', shape), shift)
        elif variant == 'sign_error':
            step = shift_right(plus_minus(xk, e_negative, db + 1), shift)
        elif variant == 'sign_data':
            step = shift_right(plus_minus(e, sign_bit(xk), db + 1), shift)
        else:
            negative = d.logic('logicalXor', e_negative, sign_bit(xk))
            unit = 1 << -shift
            step = d.mux(negative, d.const(-unit, wb), d.const(unit, wb))
        step = saturate_to(step, wb)
        start = len(g.edges)
        total_w = d.add(weights[k], step, wb + 1)
        updates.extend(e for e in g.edges[start:] if e['source'] == step[0])
        d.reg(f'w{k}', saturate_to(total_w, wb), adapt, init=initial[k])

    g.output(y, 'y')
    g.output(e, 'e')
    for k in range(taps):
        if p['exposeWeights']:
            g.output(weights[k], f'w{k}_out')
    return _finish_lms(g, p, updates, enable, primed, adapt)


def normalizer_gain(g, enable, pairs, taps, db, epsilon_bits, precision, dw, q, prefix):
    """``floor(2**q / (epsilon + sum |x|^2))`` as an unsigned signal, with the energy kept in an exact recursive register.

    ``pairs`` is one ``(incoming, outgoing)`` signal pair per real component (one for real data, two for complex):
    ``E <- E + sum in^2 - sum out^2`` on every enabled clock, mirroring the history shift that adds ``in`` and drops ``out``.
    """
    du = Dsl(g, signed=False, prefix=prefix)
    energy = du.declare('energy', dw)

    def square(v):
        node = g.node(du.uid('sq'), 'multiplier', [v, v], fmt(2 * v[2]['widthValue'], 0, True))
        return du.sx((node[0], 'dout_0', fmt(2 * v[2]['widthValue'], 0, True)), dw, False)

    gain_in = None
    for incoming, outgoing in pairs:
        add_in, sub_out = square(incoming), square(outgoing)
        gain_in = (add_in, sub_out) if gain_in is None else (du.add(gain_in[0], add_in, dw), du.add(gain_in[1], sub_out, dw))
    du.reg('energy', du.sub(du.add(energy, gain_in[0], dw), gain_in[1], dw), enable)
    denominator = du.add(energy, du.const(1 << epsilon_bits, dw), dw)
    numerator = du.const(1 << q, q + 1)
    quotient, _ = restoring_divide(g, numerator, denominator, q + 1, dw, prefix=prefix + 'div_')
    return quotient


def build_complex_lms_graph(p):
    """Complex LMS / NLMS: ``y = sum w x``, ``e = d - y``, ``w += mu * e * conj(x)`` (normalized by ``eps + sum |x|^2`` for nlms)."""
    taps, db, wb = p['taps'], p['dataBits'], p['weightBits']
    fx = db - 1 if p['dataFraction'] < 0 else p['dataFraction']
    wf = wb - 2 if p['weightFraction'] < 0 else p['weightFraction']
    mu_shift, variant, rounding = p['muShift'], p['variant'], p['rounding']
    dw, norm_q = nlms_formats(taps, db, p['normPrecision'], complex_data=True)
    shift = update_shift(variant, fx, wf, mu_shift, norm_q)
    initial = [tuple(int(v) for v in pair.split(':')) for pair in p['initialWeights'].split(',')] if p['initialWeights'].strip() else [(0, 0)] * taps
    g = GraphBuilder('lms_complex', 'Generated complex LMS adaptive filter', 'LMS')
    d = Dsl(g, signed=True, prefix='c_')
    bit = fmt(1, 0, False)

    def port(name, shape):
        g.node(name, 'inPort', [], shape)
        return (name, 'dout_0', shape)

    x_re, x_im = port('x_re', fmt(db, 0, True)), port('x_im', fmt(db, 0, True))
    d_re, d_im = port('d_re', fmt(db, 0, True)), port('d_im', fmt(db, 0, True))
    enable = port('enable', bit)

    def saturate_to(v, width):
        return d.saturate(v, width)

    def mult(a, b, name=None):
        shape = fmt(a[2]['widthValue'] + b[2]['widthValue'], 0, a[2]['signed'] or b[2]['signed'])
        node = g.node(name or d.uid('mul'), 'multiplier', [a, b], shape)
        return (node[0], 'dout_0', shape)

    def tree_sum(items):
        level = items
        while len(level) > 1:
            nxt = []
            for i in range(0, len(level), 2):
                if i + 1 == len(level):
                    nxt.append(level[i])
                else:
                    width = max(level[i][2]['widthValue'], level[i + 1][2]['widthValue']) + 1
                    nxt.append(d.add(level[i], level[i + 1], width))
            level = nxt
        return level[0]

    w_re = [d.declare(f'w{k}_re', wb) for k in range(taps)]
    w_im = [d.declare(f'w{k}_im', wb) for k in range(taps)]
    h_re = [d.declare(f'xh{k}_re', db) for k in range(taps)]
    h_im = [d.declare(f'xh{k}_im', db) for k in range(taps)]
    for k in range(taps):
        d.reg(f'xh{k}_re', ([x_re] + h_re[:-1])[k], enable)
        d.reg(f'xh{k}_im', ([x_im] + h_im[:-1])[k], enable)
    primed = d.declare('primed', 1, signed=False)
    d.reg('primed', d.const(1, 1, False), enable)
    updates = []
    adapt = d.logic('logicalAnd', enable, primed)
    dreg_re, dreg_im = d.declare('dreg_re', db), d.declare('dreg_im', db)
    d.reg('dreg_re', d_re, enable)
    d.reg('dreg_im', d_im, enable)

    real_terms, imag_terms = [], []
    for k in range(taps):
        real_terms.append(d.sub(mult(w_re[k], h_re[k]), mult(w_im[k], h_im[k]), wb + db + 1))
        imag_terms.append(d.add(mult(w_re[k], h_im[k]), mult(w_im[k], h_re[k]), wb + db + 1))
    y_re = saturate_to(d.shift_right(tree_sum(real_terms), wf, rounding), db)
    y_im = saturate_to(d.shift_right(tree_sum(imag_terms), wf, rounding), db)
    e_re = saturate_to(d.sub(dreg_re, y_re, db + 1), db)
    e_im = saturate_to(d.sub(dreg_im, y_im, db + 1), db)

    if variant == 'nlms':
        gain = normalizer_gain(g, enable, [(x_re, h_re[taps - 1]), (x_im, h_im[taps - 1])], taps, db,
                               p['epsilonBits'], p['normPrecision'], dw, norm_q, 'n_')
        b_re, b_im = mult(e_re, gain), mult(e_im, gain)
    else:
        b_re, b_im = e_re, e_im

    for k in range(taps):
        delta_re = d.add(mult(b_re, h_re[k]), mult(b_im, h_im[k]), b_re[2]['widthValue'] + db + 1)
        delta_im = d.sub(mult(b_im, h_re[k]), mult(b_re, h_im[k]), b_re[2]['widthValue'] + db + 1)
        for name, weight, delta in ((f'w{k}_re', w_re[k], delta_re), (f'w{k}_im', w_im[k], delta_im)):
            step = saturate_to(d.shift_right(delta, shift, rounding), wb)
            start = len(g.edges)
            total_w = d.add(weight, step, wb + 1)
            updates.extend(e for e in g.edges[start:] if e['source'] == step[0])
            d.reg(name, saturate_to(total_w, wb), adapt, init=initial[k][0 if name.endswith('re') else 1])

    split = p.get('splitOutput', True)
    g.complex_output(y_re, y_im, 'y', split=split)
    g.complex_output(e_re, e_im, 'e', split=split)
    if p['exposeWeights']:
        for k in range(taps):
            g.complex_output(w_re[k], w_im[k], f'w{k}', split=split, suffix='_out')
    return _finish_lms(g, p, updates, enable, primed, adapt)


def _finish_lms(g, p, updates, enable, primed, adapt):
    """Balance the forward DAG. Keep the final saturating weight recurrence single-cycle."""
    from collections import defaultdict
    from functools import lru_cache

    if not p.get('pipelined'):
        return g.module()
    nodes = {node['id']: node['data'] for node in g.nodes}
    inputs = defaultdict(list)
    for edge in g.edges:
        inputs[edge['target']].append(edge)

    def connect(edge, signal):
        src, handle, _ = signal
        edge.update(source=src, sourceHandle=handle,
                    id=f"{src}_{handle}__{edge['target']}_{edge['targetHandle']}")

    registers = {}

    def align(signal, age, goal):
        if age == goal or nodes.get(signal[0], {}).get('id') == 'constant':
            return signal
        key = (*signal[:2], goal - age)
        if key not in registers:
            registers[key] = g.node(f'pipe_{len(registers)}', 'delay', [signal, enable], signal[2],
                                    params={'delay': goal - age, 'initialValue': 0,
                                            'useClockEnable': True, 'useLocalReset': False},
                                    input_names=['din_0', 'enable'])
        return registers[key]

    @lru_cache(None)
    def balance(name):
        kind = nodes[name]['id']
        if kind == 'delay' or not inputs[name]:
            return 0
        sources = [visit(e['source'], e['sourceHandle']) for e in inputs[name]]
        age = max(t for _, t in sources)
        for edge, (pin, t) in zip(inputs[name], sources):
            connect(edge, align(pin, t, age))
        return age

    @lru_cache(None)
    def visit(name, handle):
        node = nodes[name]
        port = next(p for p in node['outputPorts'] if p['id'] == handle)
        pin = (name, handle, {k: v for k, v in port.items() if k not in ('id', 'name')})
        age = balance(name)
        # Width-only casts are wiring. Keep the divider compare, subtract and
        # select together so each quotient bit takes one enabled cycle.
        arithmetic = node['id'] in {'adder', 'subtractor', 'multiplier', 'mux2'}
        if name.startswith('n_div_') and node['id'] == 'subtractor':
            arithmetic = False
        if arithmetic:
            return align(pin, age, age + 1), age + 1
        return pin, age

    # Only the gradient operand crosses the feedback boundary. Sample the
    # exposed coefficients alongside y/e so they describe that exact result.
    sinks = [inputs[name][0] for name, node in nodes.items() if node['id'] == 'outPort']
    def align_outputs(edges):
        pins = [visit(e['source'], e['sourceHandle']) for e in edges]
        depth = max(t for _, t in pins)
        for edge, (pin, t) in zip(edges, pins):
            connect(edge, align(pin, t, depth))
        return depth

    forward = align_outputs(sinks)
    depth = align_outputs(updates)
    valid = next(e for e in inputs[adapt[0]] if e['source'] == primed[0])
    connect(valid, align(primed, 0, depth))
    result = g.module()
    result['graph'].update(dataLatency=1 + forward, gradientDelay=depth)
    return result
