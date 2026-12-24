"""Serial and N-serial FIR filters: few multipliers reused over several clocks.

Built from ordinary primitives. One *serial core* has a single multiplier stepped by a phase counter
through the coefficients ``k0..kN`` while ``data_in`` is held; each of the N partial sums lives in its own
accumulator register, selected by the phase/cycle pair, and the finished sum is captured once per frame. An
*N-serial* filter runs ``multipliers`` such cores in parallel, each on a slice of the coefficients with the
input delayed by one slice per core, and adds their outputs with a pipelined binary tree. Arithmetic is
unsigned and lossless. The structure and widths follow the OpenCores generic FIR so the outputs match it bit for bit.
"""
from math import ceil, log2

from flow_compiler.dsp_graphs import GraphBuilder
from flow_compiler.signals import fmt
from flow_compiler.graph_dsl import Dsl as _Dsl


def ceil_log2(n):
    return ceil(log2(n)) if n > 1 else 0


def validate_serial_fir_parameters(p):
    taps, m = p['order'] + 1, p['multipliers']
    if taps < 2 or taps % m or m >= taps:
        if m != 1:
            raise ValueError('multipliers must divide order + 1 and be smaller than it (use 1 for a fully serial filter)')
    if m == 1 and taps < 2:
        raise ValueError('FIR order must be at least 1')


def serial_fir_summary(p, candidate):
    taps, m = p['order'] + 1, p['multipliers']
    son = taps // m
    product = p['coefficientBits'] + p['dataBits']
    return {'tapCount': taps, 'multiplierNodes': m, 'clocksPerOutput': son, 'productWidth': product,
            'outputWidth': product + ceil_log2(taps), 'nodeCount': len(candidate['graph']['nodes']),
            'note': 'hold data_in for clocksPerOutput clocks after each enable pulse'}


def _serial_core(d, g, tag, order, cb, db, clken, data_in, ks):
    """One serial FIR core; ids are prefixed with ``tag``. Returns (data_out, valid)."""
    n, a = order + 1, ceil_log2(order + 1)
    mb = cb + db
    ob = mb + a
    bit = fmt(1, 0, False)
    sub = _Dsl(g, signed=False, prefix=tag)
    regs = {}
    for name, w in [('active', 1), ('phase', a), ('cycle', a), ('mult_sum', ob), ('out', ob), ('valid', 1)] + \
                   [(f'mult{i}', ob) for i in range(n)]:
        regs[name] = sub.declare(name, w)
    active, phase, cycle = regs['active'], regs['phase'], regs['cycle']
    phase_last = sub.eq_const(phase, order)
    sub.reg('active', sub.mux(clken, sub.const(1, 1), sub.mux(phase_last, sub.const(0, 1), active)))
    one = sub.const(1, a)
    sub.reg('phase', sub.mux(phase_last, sub.const(0, a), sub.mux(active, sub.sx(sub.add(phase, one, a), a), phase)))
    cycle_last = sub.eq_const(cycle, order)
    sub.reg('cycle', sub.mux(phase_last, sub.mux(cycle_last, sub.const(0, a), sub.sx(sub.add(cycle, one, a), a)), cycle))

    k = ks[order]
    for i in reversed(range(order)):
        k = sub.mux(sub.eq_const(phase, i), ks[i], k)
    product = sub.mul(k, data_in)                                   # cb + db bits
    chosen = regs[f'mult{order}']
    adds = []
    for p_ in range(n):                                              # which accumulator takes the new product
        hits = [sub.logic('logicalAnd', sub.eq_const(phase, (n + p_ - c) % n), sub.eq_const(cycle, c)) for c in range(n)]
        adds.append(sub.logic('logicalAnd', active, sub.logic('logicalOr', *hits) if n > 1 else hits[0]))
    for p_ in reversed(range(order)):
        chosen = sub.mux(adds[p_], regs[f'mult{p_}'], chosen)
    total = sub.add(sub.sx(product, ob), chosen, ob)
    phase_one = sub.eq_const(phase, 1)
    for p_ in range(n):
        clear = sub.logic('logicalAnd', phase_one, sub.eq_const(cycle, p_))
        sub.reg(f'mult{p_}', sub.mux(clear, sub.const(0, ob), sub.mux(adds[p_], total, regs[f'mult{p_}'])))
    held = regs['mult_sum']
    capture = regs['mult_sum']
    for c in reversed(range(n)):
        capture = sub.mux(sub.eq_const(cycle, c), regs[f'mult{c}'], capture)
    sub.reg('mult_sum', sub.mux(phase_one, capture, held))
    sub.reg('out', regs['mult_sum'], clken)
    sub.reg('valid', clken)
    return regs['out'], regs['valid']


def build_serial_fir_graph(p):
    taps, m = p['order'] + 1, p['multipliers']
    cb, db = p['coefficientBits'], p['dataBits']
    g = GraphBuilder('fir_serial', 'Generated serial FIR', 'FIR')
    d = _Dsl(g, signed=False)
    bit = fmt(1, 0, False)
    data = g.node('data_in', 'inPort', [], fmt(db, 0, False))
    clken = g.node('clken', 'inPort', [], bit)
    ks = [g.node(f'k{i}', 'inPort', [], fmt(cb, 0, False)) for i in range(taps)]
    data, clken = (data[0], 'dout_0', data[2]), (clken[0], 'dout_0', bit)
    ks = [(k[0], 'dout_0', k[2]) for k in ks]
    dout_bits = cb + db + ceil_log2(taps)
    if m == 1:
        out, valid = _serial_core(d, g, 'core_', p['order'], cb, db, clken, data, ks)
        g.output(out, 'data_out'); g.output(valid, 'valid')
        return g.module()

    son = taps // m
    son_bits = cb + db + ceil_log2(son)
    outputs, valids, feed = [], [], data
    for i in range(m):
        out, valid = _serial_core(d, g, f'son{i}_', son - 1, cb, db, clken, feed, ks[i * son:(i + 1) * son])
        outputs.append(out); valids.append(valid)
        # the next core sees the input delayed by one slice, advanced only on the enable
        node = g.node(f'input_delay_{i}', 'delay', [feed, clken], feed[2], params={
            'delay': son, 'initialValue': 0, 'useClockEnable': True, 'useLocalReset': False},
            input_names=['din_0', 'enable'])
        feed = (node[0], 'dout_0', feed[2])
    stages = ceil_log2(m)
    level = list(outputs)
    valid_chain = [valids[0]]
    for s in range(1, stages + 1):
        valid_chain.append(g.delay(f'tree_valid_{s}', valid_chain[-1], 1))
    width = son_bits
    zero = None
    for stage in range(stages):
        width += 1
        if len(level) % 2:
            zero = zero or d.const(0, son_bits)
            level.append(zero)
        # pad up so each level pairs cleanly; the reference pads the whole input list to a power of two
        nxt = []
        for j in range(0, len(level), 2):
            total = d.add(d.sx(level[j], width), d.sx(level[j + 1], width), width)
            node = g.node(f'tree_reg_{stage}_{j // 2}', 'delay', [total, valid_chain[stage]], total[2], params={
                'delay': 1, 'initialValue': 0, 'useClockEnable': True, 'useLocalReset': False},
                input_names=['din_0', 'enable'])
            nxt.append((node[0], 'dout_0', total[2]))
        level = nxt
    g.output(d.sx(level[0], dout_bits), 'data_out')
    g.output(valid_chain[stages], 'valid')
    return g.module()
