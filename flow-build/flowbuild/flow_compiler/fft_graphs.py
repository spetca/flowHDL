"""Streaming radix-2 FFT, any power of two from 4 to 4096, built from ordinary primitives.

Architecture: single-path delay feedback, decimation in frequency. One complex sample enters per enabled clock; each of
the ``log2(N)`` stages holds a feedback delay line of ``N / 2**(s+1)`` samples (shift registers when short, a
simple-dual-port RAM when long), a butterfly, and a twiddle multiplier fed from a ROM. Stage control is derived from
one counter by subtracting each stage's constant latency, so there is no per-stage state to keep aligned. The graph
stays a few hundred nodes at N = 4096; the arithmetic is exactly ``fft_model.fft_model``.

Ports: ``x_re``, ``x_im`` (signed), ``enable`` (clock enable for every register), ``sync`` (the sample presented with
``sync`` high is index 0 of a frame; frames then repeat every N enabled samples). Outputs: ``y_re``, ``y_im``,
``valid`` and ``index`` (position in the output order). ``outputOrder`` selects bit-reversed (native, no extra
memory) or natural order (a ping-pong reorder RAM; one extra frame of latency). ``inverse`` swaps real and imaginary
parts at input and output, which turns the forward transform into the inverse.
"""
from flow_compiler.dsp_graphs import GraphBuilder
from flow_compiler.signals import fmt
from flow_compiler.fft_model import stage_widths, stages_of, twiddle_table, bit_reverse
from flow_compiler.graph_dsl import Dsl


def validate_fft_parameters(p):
    n = p['points']
    stages_of(n)
    if n > 4096:
        raise ValueError('points must be at most 4096')
    if p['twiddleBits'] < 4:
        raise ValueError('twiddleBits must be at least 4')


def fft_offsets(n, pipelined=False):
    """Cumulative latency in front of each stage and at the output (``O_{L}``)."""
    offsets, total = [], 0
    for s in range(stages_of(n)):
        offsets.append(total)
        half = n >> (s + 1)
        total += half + 1
        if pipelined and half >= 2:
            total += 2
    return offsets, total


def fft_summary(p, candidate):
    n = p['points']
    _, total = fft_offsets(n, p.get('pipelined', False))
    widths = stage_widths(n, p['dataBits'], p['scaling'])
    words = sum(n >> (s + 1) for s in range(stages_of(n)))
    return {'points': n, 'stages': stages_of(n), 'latencyToFirstOutput': total + (n if p['outputOrder'] == 'natural' else 0),
            'pipelineLatency': total, 'outputWidth': widths[-1], 'feedbackWords': words,
            'twiddleWords': words, 'multipliers': 4 * (stages_of(n) - 1),
            'ramDelayLines': sum(1 for s in range(stages_of(n)) if (n >> (s + 1)) >= p['ramDelayThreshold']),
            'scaling': p['scaling'], 'outputOrder': p['outputOrder'], 'nodeCount': len(candidate['graph']['nodes'])}


def build_fft_graph(p):
    n, data_bits, tw_bits = p['points'], p['dataBits'], p['twiddleBits']
    scaling, rounding, order, inverse = p['scaling'], p['rounding'], p['outputOrder'], p['inverse']
    count = stages_of(n)
    widths = stage_widths(n, data_bits, scaling)
    offsets, total = fft_offsets(n, p.get('pipelined', False))
    g = GraphBuilder('fft', 'Generated streaming FFT', 'FFT')
    bit = fmt(1, 0, False)
    dd = Dsl(g, signed=True, prefix='d_')
    dc = Dsl(g, signed=False, prefix='c_')

    def port(name, shape):
        node = g.node(name, 'inPort', [], shape)
        return (name, 'dout_0', shape)

    x_re, x_im = port('x_re', fmt(data_bits, 0, True)), port('x_im', fmt(data_bits, 0, True))
    enable, sync = port('enable', bit), port('sync', bit)
    if inverse:
        x_re, x_im = x_im, x_re

    # ---- frame counter: c0 is the index of the sample entering now; cnt has one extra bit for the frame parity.
    cw = count + 1
    cnt = dc.declare('cnt', cw)
    c0 = dc.mux(sync, dc.const(0, cw), cnt)
    dc.reg('cnt', dc.sx(dc.add(c0, dc.const(1, cw), cw), cw), enable)

    def minus(offset):
        return dc.sx(dc.add(c0, dc.const((-offset) % (2 * n), cw), cw), cw)

    def gated(name, src, shape_source, depth=1):
        node = g.node(name, 'delay', [src, enable], shape_source[2], params={
            'delay': depth, 'initialValue': 0, 'useClockEnable': True, 'useLocalReset': False}, input_names=['din_0', 'enable'])
        return (node[0], 'dout_0', shape_source[2])

    cur_re, cur_im = x_re, x_im
    for s in range(count):
        half = n >> (s + 1)
        w_in, w_out = widths[s], widths[s + 1]
        sel_bit = count - 1 - s
        c_s = minus(offsets[s])
        sel = dc.bit(c_s, sel_bit)
        shape = fmt(w_out, 0, True)

        # feedback delay line (forward-declared output; its input is built from the butterfly below)
        use_ram = half >= p['ramDelayThreshold']
        if use_ram:
            word = 2 * w_out
            fifo_word = (f'fifo{s}_ram', 'dout_0', fmt(word, 0, False))
            f_re = dd.bits(fifo_word, word - 1, w_out)
            f_im = dd.bits(fifo_word, w_out - 1, 0)
        else:
            f_re, f_im = dd.declare(f'fifo{s}_re', w_out), dd.declare(f'fifo{s}_im', w_out)

        xr, xi = dd.sx(cur_re, w_out), dd.sx(cur_im, w_out)
        wide = w_out + 2

        def combine(a, b, kind, name):
            """a +/- b exactly, then scaled for 'half' mode (rounded, saturated)."""
            a, b = dd.sx(a, wide), dd.sx(b, wide)
            exact = dd.sx(dd.arith(kind, a, b, wide), wide)
            if scaling == 'none':
                return dd.sx(exact, w_out)
            if rounding == 'half_up':
                exact = dd.add(exact, dd.const(1, wide), wide)
            return dd.sx(dd.bits(exact, w_out + 1, 1), w_out)      # saturating narrow below

        def narrow(v):
            if scaling == 'none':
                return v
            sh = fmt(w_out, 0, True)
            node = g.node(dd.uid('sat'), 'quantize', [v], sh, params={'rounding': 'floor', 'overflow': 'saturate'},
                          outputs=[('dout_0', sh), ('overflow', fmt(1, 0, False))])
            return (node[0], 'dout_0', sh)

        def half_scaled(a, b, kind):
            a, b = dd.sx(a, wide), dd.sx(b, wide)
            exact = dd.arith(kind, a, b, wide)
            if scaling == 'none':
                return dd.sx(exact, w_out)
            if rounding == 'half_up':
                exact = dd.add(exact, dd.const(1, wide), wide)
            return narrow(dd.bits(exact, w_out + 1, 1))

        sum_re, sum_im = half_scaled(f_re, xr, 'adder'), half_scaled(f_im, xi, 'adder')
        diff_re, diff_im = half_scaled(f_re, xr, 'subtractor'), half_scaled(f_im, xi, 'subtractor')
        in_re, in_im = dd.mux(sel, diff_re, xr), dd.mux(sel, diff_im, xi)

        if use_ram:
            addr_w = max(1, (half - 1).bit_length())
            pointer = dc.declare(f'fifo{s}_ptr', addr_w)
            dc.reg(f'fifo{s}_ptr', dc.sx(dc.add(pointer, dc.const(1, addr_w), addr_w), addr_w), enable)
            ahead = dc.sx(dc.add(pointer, dc.sx(enable, addr_w, False), addr_w), addr_w)
            data = dd.concat([in_re, in_im], signed=False)
            ram_shape = fmt(2 * w_out, 0, False)
            g.node(f'fifo{s}_ram', 'simpleDualRAM', [pointer, data, ahead, enable], ram_shape, params={
                'depth': half, 'words': '0', 'mode': 'read_first'}, input_names=['din_0', 'din_1', 'din_2', 'we'])
        else:
            dd.reg(f'fifo{s}_re', in_re, enable, depth=half)
            dd.reg(f'fifo{s}_im', in_im, enable, depth=half)

        if half >= 2:                                   # twiddle multiply on the delayed half
            addr_w = count - 1 - s
            addr = dc.bits(minus(offsets[s] - 1), addr_w - 1, 0, False)
            table = twiddle_table(n, s, tw_bits)
            tshape = fmt(tw_bits, tw_bits - 2, True)

            def rom(name, words):
                node = g.node(name, 'rom', [addr, enable], tshape, params={
                    'words': ','.join(str(int(v)) for v in words), 'useClockEnable': True}, input_names=['din_0', 'enable'])
                return (node[0], 'dout_0', tshape)
            wr, wi = rom(f'tw{s}_cos', [t[0] for t in table]), rom(f'tw{s}_nsin', [t[1] for t in table])

            def mult(id, a, b):
                sh = fmt(w_out + tw_bits, tw_bits - 2, True)
                node = g.node(dd.uid(id), 'multiplier', [a, b], sh)
                pin = (node[0], 'dout_0', sh)
                return gated(node[0] + '_pipe', pin, pin) if p.get('pipelined') else pin
            def combine_products(kind, a, b):
                sh = fmt(w_out + tw_bits + 1, tw_bits - 2, True)
                node = g.node(dd.uid(kind), kind, [a, b], sh)
                pin = (node[0], 'dout_0', sh)
                return gated(node[0] + '_pipe', pin, pin) if p.get('pipelined') else pin
            def to_data(v):
                node = g.node(dd.uid('round'), 'quantize', [v], shape, params={'rounding': rounding, 'overflow': 'saturate'},
                              outputs=[('dout_0', shape), ('overflow', fmt(1, 0, False))])
                return (node[0], 'dout_0', shape)
            prod_re = to_data(combine_products('subtractor', mult('p_rr', f_re, wr), mult('p_ii', f_im, wi)))
            prod_im = to_data(combine_products('adder', mult('p_ri', f_re, wi), mult('p_ir', f_im, wr)))
            if p.get('pipelined'):
                sum_re = gated(dd.uid('sum_re_pipe'), sum_re, sum_re, 2)
                sum_im = gated(dd.uid('sum_im_pipe'), sum_im, sum_im, 2)
                sel = gated(dd.uid('select_pipe'), sel, sel, 2)
            out_re, out_im = dd.mux(sel, sum_re, prod_re), dd.mux(sel, sum_im, prod_im)
        else:
            out_re, out_im = dd.mux(sel, sum_re, f_re), dd.mux(sel, sum_im, f_im)
        cur_re, cur_im = gated(f'stage{s}_re', out_re, out_re), gated(f'stage{s}_im', out_im, out_im)

    y_re, y_im = (cur_im, cur_re) if inverse else (cur_re, cur_im)
    out_w = widths[-1]

    # ---- output index / valid: ``age`` counts enabled samples since sync, saturating at the pipeline latency
    limit = total + (n if order == 'natural' else 0)
    aw = max(1, limit.bit_length())
    age = dc.declare('age', aw)
    age_now = dc.mux(sync, dc.const(0, aw), age)
    at_limit = dc.eq_const(age_now, limit)
    dc.reg('age', dc.mux(at_limit, age_now, dc.sx(dc.add(age_now, dc.const(1, aw), aw), aw)), enable)
    c_out = minus(total)                                     # parity bit + index of the sample at the stage outputs

    if order == 'bit_reversed':
        valid_raw = dc.eq_const(age_now, limit)
        g.complex_output(y_re, y_im, 'y', split=p.get('splitOutput', True))
        g.output(valid_raw, 'valid')
        g.output(dc.bits(c_out, count - 1, 0, False), 'index')
        return g.module()

    # ---- natural order: write sequentially into one bank, read the other bank in bit-reversed address order
    parity = dc.bit(c_out, count)
    write_addr = c_out                                          # {parity, index}
    # read address is the index of the *next* sample (the RAM output register is loaded one cycle ahead)
    up = dc.sx(dc.add(c_out, dc.sx(enable, cw, False), cw), cw)
    nxt_parity, nxt_index = dc.bit(up, count), dc.bits(up, count - 1, 0, False)
    reversed_index = dc.concat([dc.bit(nxt_index, i) for i in range(count)], signed=False)    # bit 0 first = MSB
    read_addr = dc.concat([dc.logic('logicalNot', nxt_parity), reversed_index], signed=False)
    word = 2 * out_w
    data = dd.concat([y_re, y_im], signed=False)
    wr_enable = dc.logic('logicalAnd', enable, dc.eq_const(age_now, total)) if False else enable
    ram_shape = fmt(word, 0, False)
    g.node('reorder_ram', 'simpleDualRAM', [write_addr, data, read_addr, wr_enable], ram_shape, params={
        'depth': 2 * n, 'words': '0', 'mode': 'read_first'}, input_names=['din_0', 'din_1', 'din_2', 'we'])
    ram = ('reorder_ram', 'dout_0', ram_shape)
    # Keep the split graph's original node order for existing linked projects.
    if p.get('splitOutput', True):
        g.output(dd.bits(ram, word - 1, out_w), 'y_re')
        g.output(dd.bits(ram, out_w - 1, 0), 'y_im')
    else:
        g.complex_output(dd.bits(ram, word - 1, out_w), dd.bits(ram, out_w - 1, 0), 'y', split=False)
    g.output(dc.eq_const(age_now, limit), 'valid')
    g.output(dc.bits(c_out, count - 1, 0, False), 'index')
    return g.module()
