"""Time-multiplexed low-pass IIR (up to eight cascaded first-order sections on one datapath).

Rebuilt from ordinary primitives, not ported. An eight-phase counter shares three multipliers
across the sections; FIFOs of enable-gated delays hold the section states; a small FSM computes the
coefficients from the 12-bit ``freq`` word when ``ef`` is pulsed. The structure and every word width
are chosen so that the output equals the OpenCores LPF3x8 bit for bit (see tests/test_opencores_lowpass_iir.py),
including the wrapping behaviour of its fixed-width words.
"""
from flow_compiler.dsp_graphs import GraphBuilder
from flow_compiler.signals import fmt
from flow_compiler.graph_dsl import Dsl as _Dsl

COEFFICIENT_DEFAULTS = {'a0': 0x1F8, 'a1': 0xC79, 'b1': 0x441}   # round(0.2462, -0.440918, 0.5317 * 2048)
CALC_B, CALC_A11, CALC_A10, CALC_A0 = 0x440, 0x0F0, 0x0E2, 0x028
PROBES = ('tt2', 'tt1', 'd_z2', 'z1', 'z2', 'z3', 'z4', 'doi', 't1', 't2', 't3', 'dd2', 'a0', 'a1', 'b1', 'st', 'cst', 'ca', 'csr', 'cfi', 'cb1', 'ca1', 'ca0', 'cshii')


def validate_lowpass_iir_parameters(p):
    pass


def lowpass_iir_summary(p, candidate):
    return {'latency': 'about 70 clocks to settle; DO updates every 8th clock', 'initiationInterval': 8,
            'multipliers': 3, 'nodeCount': len(candidate['graph']['nodes'])}


def build_lowpass_iir_graph(p):
    g = GraphBuilder('lowpass_iir', 'Generated time-multiplexed low-pass IIR', 'IIR')
    d = _Dsl(g)
    bit = fmt(1, 0, False)
    di = g.node('di', 'inPort', [], fmt(16, 0, True))
    ef = g.node('ef', 'inPort', [], bit)
    freq = g.node('freq', 'inPort', [], fmt(12, 0, False))
    di, ef, freq = (di[0], 'dout_0', di[2]), (ef[0], 'dout_0', bit), (freq[0], 'dout_0', freq[2])

    # ---- coefficient calculator ---------------------------------------------------------
    for name, width, signed in [('cst', 5, False), ('ca', 12, True), ('csr', 12, True), ('cb1', 12, True),
                                ('ca1', 12, True), ('ca0', 12, True), ('cfi', 12, False), ('cshii', 4, False)]:
        d.declare(name, width, signed)
    cst, ca, csr, cfi = d.regs['cst'], d.regs['ca'], d.regs['csr'], d.regs['cfi']
    fi11, fi10, fi9, fi8 = (d.bit(cfi, i) for i in (11, 10, 9, 8))
    shi0 = d.logic('logicalOr', fi11, fi10)
    shi1 = d.logic('logicalAnd', d.logic('logicalNot', shi0), fi9)
    shi2 = d.logic('logicalAnd', d.logic('logicalNot', d.logic('logicalOr', shi0, fi9)), fi8)
    shi3 = d.logic('logicalNot', d.logic('logicalOr', shi0, fi9, fi8))
    shi = d.concat([shi3, shi2, shi1, shi0], signed=False)
    fn = d.mux(shi0, d.bits(cfi, 11, 3, False),
               d.mux(shi1, d.bits(cfi, 10, 2, False), d.mux(shi2, d.bits(cfi, 9, 1, False), d.bits(cfi, 8, 0, False))))
    ac1, ac0 = d.one_of(cst, [3, 17]), d.one_of(cst, [2, 17])
    c_zero, c_b = d.const(0, 12), d.const(CALC_B, 12)
    c_a1x = d.mux(shi0, d.const(CALC_A10, 12), d.const(CALC_A11, 12))
    rom = d.mux(ac1, d.mux(ac0, d.const(CALC_A0, 12), c_a1x), d.mux(ac0, c_b, c_zero))
    csubf = d.one_of(cst, [2, 3])
    csuba = d.one_of(cst, [4, 5, 17])
    fn12 = d.sx(fn, 12)                               # fn is zero-extended: '0' & fn
    alu_f = d.sub(rom, d.sx(d.concat([d.const(0, 1, False), fn], False), 12), 12)
    alu_s = d.add(ca, csr, 12)
    alu_a = d.sub(rom, ca, 12)
    q = d.mux(csubf, alu_f, d.mux(csuba, alu_a, alu_s))
    we = d.one_of(cst, [3, 4, 7, 9, 13, 14, 16, 17])
    ra, wsr = d.eq_const(cst, 12), d.one_of(cst, [5, 10])
    shift, shiftr = d.one_of(cst, [6, 7, 8]), d.one_of(cst, [11, 12, 13, 14, 15])
    d.reg('ca', d.mux(we, q, d.mux(ra, c_zero, ca)))
    sr_left = d.concat([d.bits(csr, 10, 0, False), d.const(0, 1, False)])
    sr_right = d.concat([d.bit(csr, 11), d.bits(csr, 11, 1, False)])
    d.reg('csr', d.mux(wsr, ca, d.mux(shift, sr_left, d.mux(shiftr, sr_right, csr))))
    d.reg('cst', d.mux(d.logic('logicalOr', ef, d.logic('logicalNot', d.eq_const(cst, 0))),
                       d.sx(d.add(d.sx(cst, 6, False), d.const(1, 6, False), 6), 5, False), cst))
    d.reg('cb1', q, d.eq_const(cst, 2), init=COEFFICIENT_DEFAULTS['b1'])
    d.reg('ca1', q, d.eq_const(cst, 9), init=COEFFICIENT_DEFAULTS['a1'] - 4096)
    d.reg('ca0', q, d.eq_const(cst, 17), init=COEFFICIENT_DEFAULTS['a0'])
    d.reg('cfi', freq, d.eq_const(cst, 1))
    d.reg('cshii', shi, init=1)
    a0_x, a1_x, b1_x, sh = d.regs['ca0'], d.regs['ca1'], d.regs['cb1'], d.regs['cshii']
    sh0, sh1, sh2, sh3 = (d.bit(sh, i) for i in range(4))

    # ---- datapath registers (declared first: the loops close through them) ----------------
    widths = {'st': 3, 'a1d': 12, 'b1d': 12, 'did': 16, 'dd1': 19, 'dd2': 19, 'z1d1': 22, 'z1d2': 22, 'z2d1': 21,
              'z2d2': 21, 'd_z2': 21, 'tt2': 21, 'tt2d1': 21, 'tt2d2': 21, 'tt2_z1': 22, 't1': 30, 't2': 30, 't3': 30,
              'a0d': 12, 't2z2': 20, 't2z2d1': 20, 't2z2d2': 20, 't2z2_z3': 20, 'z3d1': 20, 'z3d2': 20, 't3z3': 20,
              'dout': 16, 'd1_3': 22, 'd2_3': 21, 'd3_3': 20, 'd1_4': 22, 'd2_4': 21, 'd3_4': 20, 'd4_30': 19,
              'd4_3': 19, 'd4_40': 19, 'd4_4': 19, 'd56_1': 22, 'd56_2': 21, 'd56_3': 20, 'd56_4': 19,
              'd78_1': 22, 'd78_2': 21, 'd78_3': 20, 'd78_4': 19, 'z1': 22, 'z2': 21, 'z3': 20, 'z4': 19, 'dod': 19}
    for name, width in widths.items():
        d.declare(name, width, signed=(name != 'st'))
    R = d.regs
    st = R['st']
    in_st = lambda *values: d.one_of(st, list(values))
    d.reg('st', d.sx(d.add(d.sx(st, 4, False), d.const(1, 4, False), 4), 3, False))

    def coefficient(selected, x, default):
        return d.mux(selected, x, d.const(default, 12))
    pick_a = d.logic('logicalOr', sh0, d.logic('logicalAnd', sh1, in_st(6, 7)), d.logic('logicalAnd', sh2, in_st(0, 1)),
                     d.logic('logicalAnd', sh3, in_st(2, 3)))
    pick_b = d.logic('logicalOr', sh0, d.logic('logicalAnd', sh1, in_st(3, 4)), d.logic('logicalAnd', sh2, in_st(5, 6)),
                     d.logic('logicalAnd', sh3, in_st(7, 0)))
    a0 = coefficient(pick_a, a0_x, COEFFICIENT_DEFAULTS['a0'])
    a1 = coefficient(pick_a, a1_x, COEFFICIENT_DEFAULTS['a1'] - 4096)
    b1 = coefficient(pick_b, b1_x, COEFFICIENT_DEFAULTS['b1'])

    did = R['did']
    dii = d.mux(d.eq_const(st, 1), d.concat([d.bit(did, 15), did, d.const(0, 2, False)]), R['dod'])
    z1, z2, z3, z4 = R['z1'], R['z2'], R['z3'], R['z4']
    dd2, t1, t2, t3 = R['dd2'], R['t1'], R['t2'], R['t3']
    d.reg('a1d', a1); d.reg('b1d', b1)
    d.reg('did', di, d.eq_const(st, 0))
    d.reg('dd1', dii); d.reg('dd2', R['dd1'])
    d.reg('z1d1', z1); d.reg('z1d2', R['z1d1']); d.reg('z2d1', z2); d.reg('z2d2', R['z2d1'])
    d.reg('d_z2', d.sub(dii, z2, 21))
    tt2_next = d.add(dd2, d.bits(t2, 28, 8), 21)
    tt2 = R['tt2']
    d.reg('tt2', tt2_next)
    d.reg('tt2d1', tt2); d.reg('tt2d2', R['tt2d1'])
    d.reg('tt2_z1', d.sub(d.concat([d.bit(tt2, 20), tt2]), z1, 22))
    tt2d2 = R['tt2d2']
    tt1 = d.add(d.concat([d.bit(tt2d2, 20), tt2d2]), d.bits(t1, 28, 7), 22)
    t1z1 = d.add(R['z1d2'], d.bits(t1, 27, 7), 22)
    d.reg('t1', d.mul(d.bits(R['tt2_z1'], 21, 4), R['a1d']))
    d.reg('t2', d.mul(d.bits(R['d_z2'], 20, 3), R['b1d']))
    d.reg('a0d', a0)
    t2z2i = d.add(R['z2d2'], d.bits(t2, 28, 8), 21)
    d.reg('t2z2', d.bits(t2z2i, 19, 0))
    d.reg('t2z2d1', R['t2z2']); d.reg('t2z2d2', R['t2z2d1'])
    d.reg('t2z2_z3', d.sub(R['t2z2'], z3, 20))
    d.reg('t3', d.mul(R['a0d'], d.bits(R['t2z2_z3'], 19, 2)))
    d.reg('z3d1', z3); d.reg('z3d2', R['z3d1'])
    d.reg('t3z3', d.add(R['z3d2'], d.bits(t3, 28, 9), 20))
    tt3 = d.add(d.bits(t3, 28, 9), R['t2z2d2'], 20)
    total = d.add(d.add(d.sx(z4, 20), R['t3z3'], 20), d.const(1, 20), 20)
    keep_z4 = d.logic('logicalOr', d.logic('logicalAnd', d.logic('logicalOr', sh0, sh1), in_st(3, 4, 5, 6)),
                      d.logic('logicalAnd', sh2, in_st(5, 6)))
    doi = d.mux(keep_z4, z4, d.bits(total, 19, 1))
    d.reg('dout', d.bits(doi, 17, 2), d.eq_const(st, 6))

    t1z1_low = d.bits(t1z1, 20, 0)
    shift_in = in_st(0, 1)
    for src, dst, delayed in (('d1_3', 'd1_4', tt1), ('d2_3', 'd2_4', t1z1_low), ('d3_3', 'd3_4', tt3)):
        d.reg(src, delayed, shift_in)
        d.reg(dst, R[src], shift_in)
    capture4 = in_st(5, 6)
    d.reg('d4_30', dd2, capture4); d.reg('d4_3', R['d4_30'], capture4)
    d.reg('d4_40', R['d4_3'], capture4); d.reg('d4_4', R['d4_40'], capture4)
    # The first group above only advances when the second does not: states {0,1} and {5,6} never overlap.

    sel56_1, sel56_2, sel78_1, sel78_2 = in_st(2, 3), in_st(7, 0), in_st(4, 5), in_st(1, 2)
    for name, delay_depth, enable, source in (
            ('d56_1', 6, sel56_1, tt1), ('d56_2', 6, sel56_1, t1z1_low), ('d56_3', 6, sel56_1, tt3), ('d56_4', 12, sel56_2, dd2),
            ('d78_1', 14, sel78_1, tt1), ('d78_2', 14, sel78_1, t1z1_low), ('d78_3', 14, sel78_1, tt3), ('d78_4', 28, sel78_2, dd2)):
        d.reg(name, source, enable, depth=delay_depth)

    # MXZ1..3 select on st2 (forced to 7 for sections 0/1 phases when sh(0)); MXZ4 on st3.
    at01 = in_st(0, 1)
    lead = d.logic('logicalAnd', sh0, at01)          # st2 = 7 -> the "others" branch
    use_d4 = d.logic('logicalAnd', d.logic('logicalNot', lead), at01)
    use_56 = in_st(2, 3)
    use_78 = in_st(4, 5)

    def mxz(a4, a56, a78, other):
        return d.mux(use_d4, a4, d.mux(use_56, a56, d.mux(use_78, a78, other)))
    d.reg('z1', mxz(R['d1_4'], R['d56_1'], R['d78_1'], tt1), depth=6)
    d.reg('z2', mxz(R['d2_4'], R['d56_2'], R['d78_2'], t1z1_low), depth=3)
    d.reg('z3', mxz(R['d3_4'], R['d56_3'], R['d78_3'], tt3), depth=6)
    lead3 = d.logic('logicalAnd', sh0, in_st(5, 6))   # st3 = 4 -> dd2
    z4_src = d.mux(d.logic('logicalAnd', d.logic('logicalNot', lead3), in_st(5, 6)), R['d4_4'],
                   d.mux(in_st(7, 0), R['d56_4'], d.mux(in_st(1, 2), R['d78_4'], dd2)))
    d.reg('z4', z4_src, depth=20)
    d.reg('dod', doi, depth=3)

    g.output(R['dout'], 'y')
    if p.get('debugProbes'):
        for name in PROBES:
            src = {'doi': doi, 'a0': a0, 'a1': a1, 'b1': b1}.get(name) or R.get(name) or (tt1 if name == 'tt1' else None)
            if src:
                g.output(src, f'probe_{name}')
    return g.module()
