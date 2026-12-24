"""Arithmetic building blocks from the number-system chapter of the DSP-on-FPGA literature, as visible graphs.

Every generator is built from ordinary primitives (adders, subtractors, comparators, muxes, slices, delays), so the
algorithm can be read, simulated and exported like a hand-drawn design. Third-party code is not used; the algorithms
are the textbook ones (restoring and non-restoring division, digit-recurrence square root, modified Booth
multiplication, canonical signed digit constants, carry-save compression, distributed arithmetic) and each is checked
against exact integer arithmetic in the tests.
"""
from math import ceil, log2

from flow_compiler.dsp_graphs import GraphBuilder
from flow_compiler.signals import fmt
from flow_compiler.graph_dsl import Dsl


def ceil_log2(n):
    return ceil(log2(n)) if n > 1 else 0


# --- Divider: restoring and non-restoring digit recurrence ---------------------------------------

def validate_divider_parameters(p):
    if p['dividendBits'] < 1 or p['divisorBits'] < 1:
        raise ValueError('Word widths must be at least 1')


def divider_summary(p, candidate):
    return {'latency': p['dividendBits'] - 1 if p['pipelined'] else 0, 'iterations': p['dividendBits'],
            'quotientBits': p['dividendBits'], 'remainderBits': p['divisorBits'],
            'algorithm': p['algorithm'], 'nodeCount': len(candidate['graph']['nodes']),
            'divideByZero': 'quotient is all ones; remainder holds the dividend modulo 2**divisorBits'
                            if p['algorithm'] == 'restoring' else 'documented by the model in the tests'}


def divider_model(n, m, algorithm, dividend, divisor):
    """Bit-for-bit model of the generated hardware, including its behaviour for a zero divisor."""
    mask_m = (1 << m) - 1
    r, q = 0, 0
    if algorithm == 'restoring':
        for i in reversed(range(n)):
            shifted = (r << 1) | ((dividend >> i) & 1)
            if shifted >= divisor:
                r, bit = (shifted - divisor) & mask_m, 1
            else:
                r, bit = shifted & mask_m, 0
            q |= bit << i
        return q, r
    for i in reversed(range(n)):                     # non-restoring: r is signed, kept in m + 2 bits
        shifted = 2 * r + ((dividend >> i) & 1)
        r = shifted - divisor if r >= 0 else shifted + divisor
        r = ((r + (1 << (m + 1))) & ((1 << (m + 2)) - 1)) - (1 << (m + 1))
        q |= (1 if r >= 0 else 0) << i
    if r < 0:
        r += divisor
    return q, r & mask_m


def build_divider_graph(p):
    """Unsigned ``dividend / divisor`` by one digit-recurrence step per dividend bit, MSB first.

    *Restoring*: shift the next dividend bit into the partial remainder, subtract the divisor, and keep the
    difference only if it is not negative (that decision is the quotient bit). *Non-restoring*: the partial
    remainder may stay negative; the next step adds the divisor instead of subtracting it, the quotient bit is the
    sign of the new remainder, and one correction add at the end restores a negative final remainder. With
    ``pipelined`` every iteration is registered, so the latency is ``dividendBits - 1`` clocks (a register between iterations) and a new division can
    start every clock.
    """
    n, m, algorithm, pipelined = p['dividendBits'], p['divisorBits'], p['algorithm'], p['pipelined']
    g = GraphBuilder('divider', 'Generated digit-recurrence divider', 'Divide')
    d = Dsl(g, signed=False)
    dividend = g.node('dividend', 'inPort', [], fmt(n, 0, False))
    divisor = g.node('divisor', 'inPort', [], fmt(m, 0, False))
    dividend, divisor = (dividend[0], 'dout_0', dividend[2]), (divisor[0], 'dout_0', divisor[2])
    bit = fmt(1, 0, False)
    width = m + 1 if algorithm == 'restoring' else m + 2
    remainder = d.const(0, m if algorithm == 'restoring' else width)
    quotient_bits = []
    stage_regs = [0]

    def stage_delay(name, signal):
        if not pipelined:
            return signal
        stage_regs[0] += 1
        return g.delay(f'{name}_{stage_regs[0]}', signal, 1)

    for step, i in enumerate(reversed(range(n))):
        incoming = d.bit(dividend, i)
        if algorithm == 'restoring':
            shifted = d.concat([remainder, incoming], signed=False)             # 2r + bit, m + 1 bits
            difference = d.sub(shifted, d.sx(divisor, m + 1), m + 1)
            keep = d.logic('logicalNot', d.lt(shifted, d.sx(divisor, m + 1)))
            chosen = d.mux(keep, difference, shifted)
            remainder = d.sx(chosen, m, False)
            quotient_bits.append(keep)
        else:
            sdx = Dsl(g, signed=True, prefix=f'nr{step}_')
            negative = sdx.bit(remainder, width - 1) if step else sdx.const(0, 1, False)
            two_r = sdx.concat([sdx.bits(remainder, width - 2, 0, False), incoming], signed=True)    # 2r + bit, wraps
            plus, minus = sdx.add(two_r, sdx.sx(divisor, width, True), width), sdx.sub(two_r, sdx.sx(divisor, width, True), width)
            remainder = sdx.mux(negative, plus, minus)
            quotient_bits.append(sdx.logic('logicalNot', sdx.bit(remainder, width - 1)))
        if pipelined and step < n - 1:
            remainder = stage_delay('remainder', remainder)
            divisor = stage_delay('divisor', divisor)
            dividend = stage_delay('dividend', dividend)
            quotient_bits = [stage_delay(f'q{k}', b) for k, b in enumerate(quotient_bits)]
    if algorithm == 'non_restoring':
        sdx = Dsl(g, signed=True, prefix='fix_')
        negative = sdx.bit(remainder, width - 1)
        corrected = sdx.add(remainder, sdx.sx(divisor, width, True), width)
        remainder = sdx.mux(negative, corrected, remainder)
        remainder = sdx.bits(remainder, m - 1, 0, False)
    quotient = d.concat(quotient_bits, signed=False) if n > 1 else quotient_bits[0]
    g.output(d.sx(quotient, n, False), 'quotient')
    g.output(d.sx(remainder, m, False), 'remainder')
    return g.module()


# --- Square root: digit recurrence ----------------------------------------------------------------

def validate_sqrt_parameters(p):
    if p['inputBits'] % 2:
        raise ValueError('inputBits must be even (the algorithm consumes two bits per root bit)')


def sqrt_summary(p, candidate):
    return {'latency': p['inputBits'] // 2 - 1 if p['pipelined'] else 0, 'iterations': p['inputBits'] // 2,
            'rootBits': p['inputBits'] // 2, 'remainderBits': p['inputBits'] // 2 + 1,
            'nodeCount': len(candidate['graph']['nodes'])}


def build_sqrt_graph(p):
    """Integer square root, two input bits per iteration, MSB first (restoring digit recurrence).

    The partial remainder takes the next two bits; the trial subtrahend is ``4 * root + 1``. If the remainder is at
    least the trial value it is subtracted and the next root bit is 1, otherwise the bit is 0. After the last pair
    ``root == floor(sqrt(x))`` and ``remainder == x - root**2``.
    """
    n, pipelined = p['inputBits'], p['pipelined']
    k = n // 2
    g = GraphBuilder('sqrt', 'Generated digit-recurrence square root', 'Sqrt')
    d = Dsl(g, signed=False)
    x = g.node('x', 'inPort', [], fmt(n, 0, False))
    x = (x[0], 'dout_0', x[2])
    rem_w = k + 2
    remainder, root_bits = d.const(0, rem_w), []
    stage = [0]

    def reg(name, signal):
        if not pipelined:
            return signal
        stage[0] += 1
        return g.delay(f'{name}_{stage[0]}', signal, 1)

    for step in range(k):
        hi = n - 1 - 2 * step
        pair = d.bits(x, hi, hi - 1, False)
        shifted = d.sx(d.concat([d.sx(remainder, rem_w - 2, False), pair], signed=False), rem_w, False)      # 4r + pair
        root_word = d.concat(root_bits, signed=False) if len(root_bits) > 1 else (root_bits[0] if root_bits else None)
        parts = ([root_word] if root_word is not None else []) + [d.const(0, 1, False), d.const(1, 1, False)]
        trial = d.sx(d.concat(parts, signed=False), rem_w, False)                                              # 4*root + 1
        take = d.logic('logicalNot', d.lt(shifted, trial))
        remainder = d.mux(take, d.sub(shifted, trial, rem_w), shifted)
        root_bits = root_bits + [take]
        if pipelined and step < k - 1:
            remainder, x = reg('rem', remainder), reg('x', x)
            root_bits = [reg(f'root{i}', b) for i, b in enumerate(root_bits)]
    root = d.concat(root_bits, signed=False) if len(root_bits) > 1 else root_bits[0]
    g.output(d.sx(root, k, False), 'root')
    g.output(d.sx(remainder, k + 1, False), 'remainder')
    return g.module()


# --- Modified Booth (radix-4) multiplier, book Table 3.4 ---------------------------------------------

def validate_booth_parameters(p):
    if p['multiplierBits'] < 2 or p['multiplicandBits'] < 2:
        raise ValueError('Word widths must be at least 2')


def booth_groups(p):
    n = p['multiplierBits'] + (0 if p['signed'] else 1)          # unsigned operands get a zero sign bit
    return (n + 1) // 2


class _Stages:
    """Advance every active operand at a reduction boundary, including odd leftovers."""
    def __init__(self, graph, parameters):
        self.graph = graph
        self.enabled = parameters.get('pipelined', False)
        self.count = 0

    def advance(self, terms):
        if not self.enabled:
            return terms
        self.count += 1
        return [self.graph.delay(f'stage{self.count}_word{i}', pin, 1)
                for i, pin in enumerate(terms)]

    def module(self):
        result = self.graph.module()
        if self.enabled:
            result['graph']['dataLatency'] = self.count
        return result


def booth_summary(p, candidate):
    return {'latency': candidate['graph'].get('dataLatency', 0), 'partialProducts': booth_groups(p), 'schoolbookPartialProducts': p['multiplierBits'],
            'outputBits': p['multiplierBits'] + p['multiplicandBits'],
            'nodeCount': len(candidate['graph']['nodes'])}


def build_booth_graph(p):
    """Signed (or unsigned) multiplier with radix-4 Booth recoding: about half as many partial products.

    Each overlapping triplet ``(MR[2g+1], MR[2g], MR[2g-1])`` selects ``0, +-MD`` or ``+-2*MD`` exactly as Table 3.4;
    the partial products are shifted by ``2g`` and summed in a balanced adder tree.
    """
    n, m, signed = p['multiplierBits'], p['multiplicandBits'], p['signed']
    g = GraphBuilder('booth_multiplier', 'Generated radix-4 Booth multiplier', 'Booth')
    stages = _Stages(g, p)
    d = Dsl(g, signed=True)
    mr_in = g.node('multiplier', 'inPort', [], fmt(n, 0, signed))
    md_in = g.node('multiplicand', 'inPort', [], fmt(m, 0, signed))
    mr, md = (mr_in[0], 'dout_0', mr_in[2]), (md_in[0], 'dout_0', md_in[2])
    nn = n + (0 if signed else 1)
    mm = m + (0 if signed else 1)
    mr_s, md_s = d.sx(mr, nn + (nn % 2)), d.sx(md, mm)
    if not signed:                                              # zero-extended copies read as non-negative signed values
        mr_s = d.sx(d.concat([d.const(0, 1, False), mr], signed=False), nn + (nn % 2))
        md_s = d.sx(d.concat([d.const(0, 1, False), md], signed=False), mm)
    width = n + m
    groups = booth_groups(p)
    bits = [d.bit(mr_s, i) for i in range(mr_s[2].width)]
    zero = d.const(0, 1, False)
    total_terms = []
    for gi in range(groups):
        b2, b1 = bits[2 * gi + 1], bits[2 * gi]
        b0 = bits[2 * gi - 1] if gi else zero
        notb = lambda s: d.logic('logicalNot', s)
        one = d.logic('logicalXor', b1, b0)
        two = d.logic('logicalOr', d.logic('logicalAnd', notb(b2), b1, b0), d.logic('logicalAnd', b2, notb(b1), notb(b0)))
        negative = d.logic('logicalAnd', b2, notb(d.logic('logicalAnd', b1, b0)))
        wide = mm + 2
        md_wide = d.sx(md_s, wide)
        doubled = d.sx(d.concat([md_s, zero]), wide)
        magnitude = d.mux(two, doubled, d.mux(one, md_wide, d.const(0, wide)))
        node = g.node(d.uid('neg'), 'negate', [magnitude], fmt(wide + 1, 0, True))
        negated = d.sx((node[0], 'dout_0', fmt(wide + 1, 0, True)), wide)
        product = d.mux(negative, negated, magnitude)
        shifted = d.concat([product, d.const(0, 2 * gi, False)]) if gi else product
        total_terms.append(d.sx(shifted, width))
    level = stages.advance(total_terms)
    while len(level) > 1:
        nxt = [d.add(level[i], level[i + 1], width) if i + 1 < len(level) else level[i] for i in range(0, len(level), 2)]
        level = stages.advance(nxt)
    out = level[0]
    if not signed:
        out = d.sx(out, width, False)
    g.output(out, 'product')
    return stages.module()


# --- Constant multiplier from canonical signed digits ------------------------------------------------------

def csd_digits(value):
    """Canonical signed digit recoding: ``[(sign, shift), ...]`` with no two adjacent non-zero digits."""
    digits, shift, v = [], 0, value
    while v:
        if v & 1:
            digit = 2 - (v & 3)                             # +1 if v % 4 == 1, -1 if v % 4 == 3
            digits.append((digit, shift))
            v -= digit
        v >>= 1
        shift += 1
    return digits


def validate_csd_parameters(p):
    if abs(p['constant']) > (1 << 30):
        raise ValueError('constant is too large')


def csd_summary(p, candidate):
    digits = csd_digits(p['constant'])
    return {'latency': candidate['graph'].get('dataLatency', 0), 'digits': [(s, k) for s, k in digits], 'adders': max(0, len(digits) - 1),
            'binaryAdders': max(0, bin(abs(p['constant'])).count('1') - 1), 'outputBits': csd_output_bits(p),
            'nodeCount': len(candidate['graph']['nodes'])}


def csd_output_bits(p):
    return p['dataBits'] + max(1, abs(p['constant']).bit_length()) + 1


def build_csd_multiplier_graph(p):
    """``y = constant * x`` as a sum of shifted copies of ``x``, one per non-zero canonical signed digit."""
    bits = p['dataBits']
    out_bits = csd_output_bits(p)
    g = GraphBuilder('csd_multiplier', 'Generated constant multiplier', 'CSD')
    stages = _Stages(g, p)
    d = Dsl(g, signed=True)
    x = g.node('x', 'inPort', [], fmt(bits, 0, True))
    x = (x[0], 'dout_0', x[2])
    digits = csd_digits(p['constant'])
    if not digits:
        g.output(d.const(0, out_bits), 'y')
        return stages.module()
    acc = None
    for sign, shift in sorted(digits, key=lambda t: (-t[0], t[1])):          # positive digits first
        term = d.sx(d.concat([x, d.const(0, shift, False)]) if shift else x, out_bits)
        if acc is None:
            if sign < 0:
                node = g.node(d.uid('neg'), 'negate', [term], fmt(out_bits + 1, 0, True))
                term = d.sx((node[0], 'dout_0', fmt(out_bits + 1, 0, True)), out_bits)
            acc = term
        else:
            acc = d.arith('adder' if sign > 0 else 'subtractor', acc, term, out_bits)
        acc, x = stages.advance([acc, x])
    g.output(acc, 'y')
    return stages.module()


# --- Carry-save adder and ripple-carry adder (book 3.3) ------------------------------------------------------

def csa_total_bits(p):
    return p['width'] + ceil_log2(p['operands'])


def validate_csa_parameters(p):
    if p['operands'] < 3:
        raise ValueError('A carry-save compressor needs at least three operands')


def csa_summary(p, candidate):
    return {'latency': candidate['graph'].get('dataLatency', 0), 'compressors': p['operands'] - 2, 'wordBits': csa_total_bits(p), 'nodeCount': len(candidate['graph']['nodes'])}


def build_carry_save_graph(p):
    """Reduce ``operands`` unsigned words to a sum word and a carry word with 3:2 compressors; ``S + C`` = the total.

    Each compressor is ``s = a ^ b ^ c`` and ``carry = (ab + ac + bc) << 1`` on whole words (book equations 3.5, 3.6 applied
    in every bit position). ``total`` finishes with one carry-propagate add.
    """
    k, w = p['operands'], p['width']
    bits = csa_total_bits(p)
    g = GraphBuilder('carry_save_adder', 'Generated carry-save adder', 'CSA')
    stages = _Stages(g, p)
    d = Dsl(g, signed=False)
    words = []
    for i in range(k):
        node = g.node(f'a{i}', 'inPort', [], fmt(w, 0, False))
        words.append(d.sx((node[0], 'dout_0', node[2]), bits))
    while len(words) > 2:
        nxt = []
        for i in range(0, len(words) - 2, 3) if len(words) >= 3 else []:
            a, b, c = words[i:i + 3]
            s = d.bitwise('logicalXor', a, b, c)
            majority = d.bitwise('logicalOr', d.bitwise('logicalAnd', a, b), d.bitwise('logicalAnd', a, c), d.bitwise('logicalAnd', b, c))
            carry = d.sx(d.concat([d.bits(majority, bits - 2, 0, False), d.const(0, 1, False)], signed=False), bits, False)
            nxt += [s, carry]
        nxt += words[len(words) - (len(words) % 3):] if len(words) % 3 else []
        words = stages.advance(nxt)
    g.output(words[0], 'sum_word')
    g.output(words[1], 'carry_word')
    g.output(d.add(words[0], words[1], bits), 'total')
    return stages.module()


def validate_ripple_parameters(p):
    if p['width'] < 1:
        raise ValueError('width must be at least 1')


def ripple_summary(p, candidate):
    return {'latency': candidate['graph'].get('dataLatency', 0), 'fullAdders': p['width'], 'gateDelays': 2 * p['width'] + 1, 'nodeCount': len(candidate['graph']['nodes'])}


def build_ripple_adder_graph(p):
    """Gate-level ripple-carry adder: one full adder per bit from XOR/AND/OR blocks (book Figure 3.4(b), eqs 3.5-3.7)."""
    w = p['width']
    g = GraphBuilder('ripple_carry_adder', 'Generated ripple-carry adder', 'RCA')
    stages = _Stages(g, p)
    d = Dsl(g, signed=False)
    a = g.node('a', 'inPort', [], fmt(w, 0, False))
    b = g.node('b', 'inPort', [], fmt(w, 0, False))
    cin = g.node('carry_in', 'inPort', [], fmt(1, 0, False))
    a, b, carry = (a[0], 'dout_0', a[2]), (b[0], 'dout_0', b[2]), (cin[0], 'dout_0', cin[2])
    sums = []
    for i in range(w):
        ai, bi = d.bit(a, i), d.bit(b, i)
        axb = d.logic('logicalXor', ai, bi)                                  # shared term of eq. (3.7)
        sums.append(d.logic('logicalXor', axb, carry))
        carry = d.logic('logicalOr', d.logic('logicalAnd', axb, carry), d.logic('logicalAnd', ai, bi))
        if (i + 1) % 4 == 0 and i + 1 < w:
            a, b, carry, *sums = stages.advance([a, b, carry, *sums])
    g.output(d.concat(list(reversed(sums)), signed=False) if w > 1 else sums[0], 'sum')
    g.output(carry, 'carry_out')
    return stages.module()


# --- Number-system conversions (book section 3.2) ----------------------------------------------------------

CODE_MODES = ['binary_to_gray', 'gray_to_binary', 'twos_to_sign_magnitude', 'sign_magnitude_to_twos',
              'twos_to_ones', 'ones_to_twos', 'binary_to_bcd', 'bcd_to_binary', 'digit_to_2421', 'digit_to_decimal_gray']
# Table 3.1: the 2421 code and the cyclic Gray code for decimal digits 0..9
CODE_2421 = [0b0000, 0b0001, 0b0010, 0b0011, 0b0100, 0b1011, 0b1100, 0b1101, 0b1110, 0b1111]
CODE_DECIMAL_GRAY = [0b0000, 0b0001, 0b0011, 0b0010, 0b0110, 0b1110, 0b1010, 0b1011, 0b1001, 0b1000]


def bcd_digits(width):
    return len(str((1 << width) - 1))


def code_convert_model(mode, width, value):
    """Reference conversion of the raw bit pattern ``value`` (0 <= value < 2**width), the generated hardware's contract."""
    mask = (1 << width) - 1
    top = 1 << (width - 1)
    if mode == 'binary_to_gray':
        return value ^ (value >> 1)
    if mode == 'gray_to_binary':
        out, v = 0, value
        while v:
            out ^= v
            v >>= 1
        return out
    if mode == 'twos_to_sign_magnitude':
        negative = bool(value & top)
        magnitude = ((-value) & mask) if negative else value
        return (top if negative else 0) | (magnitude & (top - 1))
    if mode == 'sign_magnitude_to_twos':
        magnitude = value & (top - 1)
        return ((-magnitude) & mask) if value & top else magnitude
    if mode == 'twos_to_ones':
        return ((value - 1) & mask) if value & top else value
    if mode == 'ones_to_twos':
        return ((value + 1) & mask) if value & top else value
    if mode == 'binary_to_bcd':
        digits = bcd_digits(width)
        return int(''.join(format(int(c), '04b') for c in str(value).zfill(digits)), 2)
    if mode == 'bcd_to_binary':
        total = 0
        for i in range(bcd_digits(width) - 1, -1, -1):
            total = total * 10 + ((value >> (4 * i)) & 0xF)
        return total & mask
    if mode == 'digit_to_2421':
        return CODE_2421[value] if value < 10 else 0
    if mode == 'digit_to_decimal_gray':
        return CODE_DECIMAL_GRAY[value] if value < 10 else 0
    raise ValueError(mode)


def code_output_bits(mode, width):
    if mode == 'binary_to_bcd':
        return 4 * bcd_digits(width)
    if mode in ('digit_to_2421', 'digit_to_decimal_gray'):
        return 4
    return width


def validate_code_parameters(p):
    if p['mode'] in ('digit_to_2421', 'digit_to_decimal_gray') and p['width'] != 4:
        raise ValueError('digit_to_* modes take a 4-bit input')
    if p['mode'] == 'bcd_to_binary' and p['width'] > 20:
        raise ValueError('bcd_to_binary is limited to 20 bits')
    if p['mode'].endswith('_magnitude') or 'sign_magnitude' in p['mode'] or p['mode'] in ('twos_to_ones', 'ones_to_twos'):
        if p['width'] < 2:
            raise ValueError('width must be at least 2')


def code_summary(p, candidate):
    return {'latency': candidate['graph'].get('dataLatency', int(p['mode'].startswith('digit_to_'))),
            'mode': p['mode'], 'inputBits': p['width'] if p['mode'] != 'bcd_to_binary' else 4 * bcd_digits(p['width']),
            'outputBits': code_output_bits(p['mode'], p['width']), 'nodeCount': len(candidate['graph']['nodes'])}


def build_code_convert_graph(p):
    """Number-code conversion on raw bit patterns: Gray, sign-magnitude, one's/two's complement, BCD (double dabble), 2421."""
    mode, w = p['mode'], p['width']
    g = GraphBuilder('number_code', 'Generated number-code converter', 'Code')
    stages = _Stages(g, p)
    d = Dsl(g, signed=False)
    in_bits = 4 * bcd_digits(w) if mode == 'bcd_to_binary' else w
    x_in = g.node('x', 'inPort', [], fmt(in_bits, 0, False))
    x = (x_in[0], 'dout_0', x_in[2])
    out_bits = code_output_bits(mode, w)

    def negate_to(v, width):
        wide = d.sx(v, width + 1)
        zero = d.const(0, width + 1)
        return d.sx(d.sub(zero, wide, width + 1), width)

    if mode == 'binary_to_gray':
        shifted = d.concat([d.const(0, 1, False), d.bits(x, w - 1, 1, False)], signed=False)
        y = d.bitwise('logicalXor', x, shifted)
    elif mode == 'gray_to_binary':
        bits = [d.bit(x, w - 1)]
        for i in range(w - 2, -1, -1):
            bits.append(d.logic('logicalXor', bits[-1], d.bit(x, i)))
        y = d.concat(bits, signed=False) if w > 1 else bits[0]
    elif mode == 'twos_to_sign_magnitude':
        sign = d.bit(x, w - 1)
        magnitude = d.mux(sign, d.bits(negate_to(x, w), w - 2, 0, False), d.bits(x, w - 2, 0, False))
        y = d.concat([sign, magnitude], signed=False)
    elif mode == 'sign_magnitude_to_twos':
        sign = d.bit(x, w - 1)
        magnitude = d.sx(d.bits(x, w - 2, 0, False), w, False)
        y = d.mux(sign, negate_to(magnitude, w), magnitude)
    elif mode == 'twos_to_ones':
        sign = d.bit(x, w - 1)
        y = d.mux(sign, d.sx(d.sub(x, d.const(1, w), w), w, False), x)
    elif mode == 'ones_to_twos':
        sign = d.bit(x, w - 1)
        y = d.mux(sign, d.sx(d.add(x, d.const(1, w), w), w, False), x)
    elif mode in ('digit_to_2421', 'digit_to_decimal_gray'):
        table = CODE_2421 if mode == 'digit_to_2421' else CODE_DECIMAL_GRAY
        node = g.node('lookup', 'rom', [x], fmt(4, 0, False), params={'words': ','.join(map(str, table + [0] * 6))})
        y = (node[0], 'dout_0', node[2])
    elif mode == 'binary_to_bcd':
        digits = bcd_digits(w)
        regs = [d.const(0, 4) for _ in range(digits)]                  # unsigned 4-bit digits
        for i in range(w - 1, -1, -1):
            adjusted = []
            for digit in regs:
                big = d.ge(digit, d.const(5, 4))
                plus = d.sx(d.add(d.sx(digit, 5, False), d.const(3, 5, False), 5), 4, False)
                adjusted.append(d.mux(big, plus, digit))
            carries = [d.bit(x, i)] + [d.bit(adjusted[k], 3) for k in range(digits - 1)]
            regs = [d.concat([d.bits(adjusted[k], 2, 0, False), carries[k]], signed=False) for k in range(digits)]
            x, *regs = stages.advance([x, *regs])
        y = d.concat(list(reversed(regs)), signed=False)
    elif mode == 'bcd_to_binary':
        digits = bcd_digits(w)
        total = d.const(0, w + 4)
        for i in range(digits - 1, -1, -1):
            digit = d.sx(d.bits(x, 4 * i + 3, 4 * i, False), w + 4, False)
            tenfold = d.sx(d.add(d.sx(d.concat([total, d.const(0, 3, False)], signed=False), w + 8, False),
                                 d.sx(d.concat([total, d.const(0, 1, False)], signed=False), w + 8, False), w + 8), w + 4, False)
            total = d.sx(d.add(tenfold, digit, w + 4), w + 4, False)
            x, total = stages.advance([x, total])
        y = d.sx(total, w, False)
    else:
        raise ValueError(mode)
    # The decimal digit lookups already have a synchronous ROM.
    if mode.startswith('digit_to_'):
        stages.count = 1
    elif not stages.count:
        y, = stages.advance([y])
    g.output(d.sx(y, out_bits, False), 'y')
    return stages.module()


# --- Distributed-arithmetic FIR (book section 6.5) ----------------------------------------------------------------

def da_coefficients(p):
    values = [int(v) for v in p['coefficients'].split(',') if v.strip()]
    return values


def validate_da_parameters(p):
    values = da_coefficients(p)
    if not 2 <= len(values) <= 10:
        raise ValueError('distributed arithmetic needs 2 to 10 coefficients (the ROM has 2**taps words)')


def da_output_bits(p):
    values = da_coefficients(p)
    return p['dataBits'] + max(1, (sum(abs(v) for v in values) + 1).bit_length()) + 1


def da_summary(p, candidate):
    k = len(da_coefficients(p))
    return {'taps': k, 'romWords': p['dataBits'] * (1 << k), 'romBits': p['dataBits'] * (1 << k) * da_rom_bits(p),
            'outputBits': da_output_bits(p), 'latency': 2, 'multipliers': 0, 'nodeCount': len(candidate['graph']['nodes'])}


def da_rom_bits(p):
    values = da_coefficients(p)
    return max(1, max(sum(v for v in values if v > 0), -sum(v for v in values if v < 0)).bit_length() + 1)


def da_table(values):
    """ROM image: word ``a`` is the sum of the coefficients whose address bit is set."""
    return [sum(c for k, c in enumerate(values) if (a >> k) & 1) for a in range(1 << len(values))]


def build_da_fir_graph(p):
    """FIR without multipliers: ``y = sum_b 2**b * ROM[bit b of every tap]``, with the sign bit weighted negatively.

    Equation (6.x): for two's complement ``x_k = -x_k[n-1] 2**(n-1) + sum x_k[b] 2**b``, so
    ``y = sum_b 2**b * (sum_k c_k x_k[b])`` and the inner sum depends only on K bits: one ROM word. One ROM per bit position
    (identical contents) is read in parallel and the words are added with shifts. ``x`` and the ROM outputs are registered.
    """
    values, n = da_coefficients(p), p['dataBits']
    k = len(values)
    out_bits = da_output_bits(p)
    rom_bits = da_rom_bits(p)
    g = GraphBuilder('da_fir', 'Generated distributed-arithmetic FIR', 'DA')
    d = Dsl(g, signed=True)
    x_in = g.node('x', 'inPort', [], fmt(n, 0, True))
    x = (x_in[0], 'dout_0', x_in[2])
    history = [d.declare(f'xh{i}', n) for i in range(k)]
    sources = [x] + history[:-1]
    for i in range(k):
        d.reg(f'xh{i}', sources[i])
    table = ','.join(str(v) for v in da_table(values))
    terms = []
    for b in range(n):
        address = d.concat([d.bit(history[i], b) for i in reversed(range(k))], signed=False) if k > 1 else d.bit(history[0], b)
        shape = fmt(rom_bits, 0, True)
        node = g.node(f'rom_bit{b}', 'rom', [address], shape, params={'words': table})
        word = d.sx((node[0], 'dout_0', shape), out_bits)
        shifted = d.sx(d.concat([word, d.const(0, b, False)]) if b else word, out_bits)
        if b == n - 1:                                            # the sign bit carries negative weight
            node = g.node(d.uid('neg'), 'negate', [shifted], fmt(out_bits + 1, 0, True))
            shifted = d.sx((node[0], 'dout_0', fmt(out_bits + 1, 0, True)), out_bits)
        terms.append(shifted)
    level = terms
    while len(level) > 1:
        level = [d.add(level[i], level[i + 1], out_bits) if i + 1 < len(level) else level[i] for i in range(0, len(level), 2)]
    g.output(level[0], 'y')
    return g.module()


# --- Reciprocal: table seed plus Newton-Raphson (book sections 3.5.2 and 3.6.3) --------------------------------------

def reciprocal_table(m, g):
    """Entries for ``1/b`` over ``m``-bit address intervals of ``b`` in [1, 2), with ``m + g + 1`` fraction bits.

    Each entry is the integer nearest the interval's relative-error-optimal value that minimizes the worst relative error
    over the interval (the book's table: ``m`` bits after the leading one, ``g`` guard bits).
    """
    bits = m + g + 1
    scale = 1 << bits
    entries = []
    for j in range(1 << m):
        lo, hi = 1 + j / 2 ** m, 1 + (j + 1) / 2 ** m
        centre = int(round(2 / (lo + hi) * scale))
        best = min(range(centre - 3, centre + 4), key=lambda q: max(abs(q / scale * lo - 1), abs(q / scale * hi - 1)))
        entries.append(best)
    return entries


def reciprocal_model(b_raw, *, input_bits, table_bits, guard_bits, iterations, output_fraction, rounding='half_up'):
    """Integer reciprocal of ``b = b_raw / 2**(input_bits-1)`` (b in [1, 2)); returns the raw value with ``output_fraction`` bits."""
    m, fx = table_bits, table_bits + guard_bits + 1
    address = (b_raw >> (input_bits - 1 - m)) & ((1 << m) - 1)
    x = reciprocal_table(m, guard_bits)[address] << (output_fraction - fx)
    one = 1 << output_fraction
    for _ in range(iterations):
        t = (b_raw * x + (1 << (input_bits - 2) if rounding == 'half_up' else 0)) >> (input_bits - 1)
        e = 2 * one - t
        x = (x * e + (one >> 1 if rounding == 'half_up' else 0)) >> output_fraction
        x = max(0, min(one, x))
    return x


def validate_reciprocal_parameters(p):
    if p['tableBits'] >= p['inputBits']:
        raise ValueError('tableBits must be less than inputBits')
    if p['outputFraction'] < p['tableBits'] + p['guardBits'] + 1:
        raise ValueError('outputFraction must be at least tableBits + guardBits + 1')


def reciprocal_summary(p, candidate):
    return {'tableWords': 1 << p['tableBits'], 'tableBits': p['tableBits'] + p['guardBits'] + 1, 'iterations': p['iterations'],
            'multipliers': 2 * p['iterations'], 'outputBits': p['outputFraction'] + 1,
            'latency': 1 + (4 * p['iterations'] if p.get('pipelined') else 0),
            'seedPrecisionBits': p['tableBits'] + 1 - log2(1 + 2.0 ** -(p['guardBits'] + 1)),
            'nodeCount': len(candidate['graph']['nodes'])}


def build_reciprocal_graph(p):
    """``1/b`` for normalized ``b`` in [1, 2): ROM seed, then ``x <- x (2 - b x)`` per iteration (quadratic convergence)."""
    B, m, gd, k, F, rounding = p['inputBits'], p['tableBits'], p['guardBits'], p['iterations'], p['outputFraction'], p['rounding']
    fx = m + gd + 1
    g = GraphBuilder('reciprocal', 'Generated reciprocal', 'Recip')
    d = Dsl(g, signed=False)
    b_in = g.node('b', 'inPort', [], fmt(B, 0, False))
    b = (b_in[0], 'dout_0', b_in[2])
    address = d.bits(b, B - 2, B - 1 - m, False)
    seed = g.node('seed', 'rom', [address], fmt(fx, 0, False), params={'words': ','.join(map(str, reciprocal_table(m, gd)))})
    x = d.sx(d.concat([(seed[0], 'dout_0', seed[2]), d.const(0, F - fx, False)], signed=False) if F > fx else (seed[0], 'dout_0', seed[2]), F + 1, False)
    b_aligned = g.delay('b_aligned', b, 1)                              # the ROM read takes one clock
    one = 1 << F
    for i in range(k):
        di = Dsl(g, signed=False, prefix=f'nr{i}_')
        product = di.mul(b_aligned, x)                                   # B + F + 1 bits
        if p.get('pipelined'):
            product = g.delay(f'nr{i}_bx', product, 1)
            x = g.delay(f'nr{i}_estimate', x, 2)
        t = di.sx(di.shift_right(product, B - 1, rounding), F + 2, False)
        e = di.sx(di.sub(di.const(2 * one, F + 2), t, F + 2), F + 2, False)
        if p.get('pipelined'):
            e = g.delay(f'nr{i}_error', e, 1)
        correction = di.mul(x, e)
        if p.get('pipelined'):
            correction = g.delay(f'nr{i}_correction', correction, 1)
        refined = di.shift_right(correction, F, rounding)
        x = di.sx(refined, F + 1, False)
        over = di.lt(di.const(one, F + 1), x)
        x = di.mux(over, di.const(one, F + 1), x)
        if p.get('pipelined'):
            x = g.delay(f'nr{i}_result', x, 1)
            if i + 1 < k:
                b_aligned = g.delay(f'nr{i}_divisor', b_aligned, 4)
    g.output(d.sx(x, F + 1, False), 'y')
    return g.module()


# --- Unified CORDIC, book section 3.4.4 (equations 3.18, Tables 3.6 and 3.7) --------------------------------------------

from math import atan, atanh, sqrt


def cordic_schedule(configuration, stages):
    """Shift amount for every iteration. Hyperbolic CORDIC repeats iterations 4, 13, 40, ... to converge."""
    if configuration == 'hyperbolic':
        out, i, repeats = [], 1, {4, 13, 40}
        while len(out) < stages:
            out.append(i)
            if i in repeats and len(out) < stages and out.count(i) == 1:
                out.append(i)
            i += 1
        return out[:stages]
    return list(range(stages))


def cordic_angle(configuration, shift):
    return {'circular': atan(2.0 ** -shift), 'linear': 2.0 ** -shift, 'hyperbolic': atanh(2.0 ** -shift) if shift else 0.0}[configuration]


def cordic_gain(configuration, stages):
    gain = 1.0
    for shift in cordic_schedule(configuration, stages):
        if configuration == 'circular':
            gain *= sqrt(1 + 2.0 ** (-2 * shift))
        elif configuration == 'hyperbolic':
            gain *= sqrt(1 - 2.0 ** (-2 * shift))
    return gain


def cordic_constants(configuration, stages, angle_fraction):
    return [round(cordic_angle(configuration, s) * (1 << angle_fraction)) for s in cordic_schedule(configuration, stages)]


def wrap_signed(value, bits):
    value &= (1 << bits) - 1
    return value - (1 << bits) if value >> (bits - 1) else value


def cordic_model(x, y, z, *, width, angle_bits, angle_fraction, stages, configuration, mode):
    """Bit-exact model: wrapping signed arithmetic, arithmetic right shifts, the generated hardware's contract."""
    m = {'circular': 1, 'linear': 0, 'hyperbolic': -1}[configuration]
    schedule = cordic_schedule(configuration, stages)
    constants = cordic_constants(configuration, stages, angle_fraction)
    for shift, e in zip(schedule, constants):
        up = (y < 0) if mode == 'vectoring' else (z >= 0)
        xs, ys = x >> shift, y >> shift
        if up:
            x, y, z = x - m * ys, y + xs, z - e
        else:
            x, y, z = x + m * ys, y - xs, z + e
        x, y, z = wrap_signed(x, width), wrap_signed(y, width), wrap_signed(z, angle_bits)
    return x, y, z


def validate_cordic_unified_parameters(p):
    if p['angleFraction'] >= p['angleBits']:
        raise ValueError('angleFraction must be less than angleBits')
    if p['stages'] < 2:
        raise ValueError('stages must be at least 2')


def cordic_unified_summary(p, candidate):
    return {'gain': cordic_gain(p['configuration'], p['stages']), 'schedule': cordic_schedule(p['configuration'], p['stages']),
            'latency': p['stages'] - 1 if p['pipelined'] else 0, 'nodeCount': len(candidate['graph']['nodes'])}


def build_cordic_unified_graph(p):
    """Unrolled unified CORDIC: ``x <- x - m d y 2^-i``, ``y <- y + d x 2^-i``, ``z <- z - d e_i`` (eq. 3.18).

    ``rotation`` drives ``z`` to zero (``d = +1`` while ``z >= 0``); ``vectoring`` drives ``y`` to zero (``d = +1`` while
    ``y < 0``). The three configurations differ in ``m`` and in the angle table. Outputs carry the configuration's gain
    (about 1.6468 circular, 0.8282 hyperbolic, 1 linear); words wrap, so leave headroom for the gain.
    """
    w, zb, zf, stages = p['width'], p['angleBits'], p['angleFraction'], p['stages']
    configuration, mode, pipelined = p['configuration'], p['mode'], p['pipelined']
    m = {'circular': 1, 'linear': 0, 'hyperbolic': -1}[configuration]
    g = GraphBuilder('cordic_unified', 'Generated unified CORDIC', 'CORDIC')
    d = Dsl(g, signed=True)
    ports = {name: g.node(name, 'inPort', [], fmt(bits, 0, True)) for name, bits in (('x', w), ('y', w), ('z', zb))}
    x, y, z = ((ports[n][0], 'dout_0', ports[n][2]) for n in 'xyz')
    constants = cordic_constants(configuration, stages, zf)
    for i, (shift, e) in enumerate(zip(cordic_schedule(configuration, stages), constants)):
        di = Dsl(g, signed=True, prefix=f'it{i}_')
        up = di.logic('logicalNot', di.bit(z, zb - 1)) if mode == 'rotation' else di.bit(y, w - 1)
        xs, ys = di.sx(di.shift_right(x, shift), w), di.sx(di.shift_right(y, shift), w)
        ec = di.const(e, zb)
        y_next = di.mux(up, di.add(y, xs, w), di.sub(y, xs, w))
        z_next = di.mux(up, di.sub(z, ec, zb), di.add(z, ec, zb))
        if m == 0:
            x_next = x
        elif m == 1:
            x_next = di.mux(up, di.sub(x, ys, w), di.add(x, ys, w))
        else:
            x_next = di.mux(up, di.add(x, ys, w), di.sub(x, ys, w))
        x, y, z = x_next, y_next, z_next
        if pipelined and i < stages - 1:
            x, y, z = g.delay(f'x_reg{i}', x, 1), g.delay(f'y_reg{i}', y, 1), g.delay(f'z_reg{i}', z, 1)
    g.output(x, 'x_out'); g.output(y, 'y_out'); g.output(z, 'z_out')
    return g.module()


def restoring_divide(g, dividend, divisor, n, m, prefix='div_'):
    """Inline unsigned restoring divider on existing signals (``n``-bit dividend, ``m``-bit divisor).

    Returns ``(quotient, remainder)`` signals. It is the combinational circuit of ``flow.divider``; a zero divisor gives an
    all-ones quotient. Used by NLMS to normalize the step size.
    """
    d = Dsl(g, signed=False, prefix=prefix)
    remainder = d.const(0, m)
    bits = []
    divisor_wide = d.sx(divisor, m + 1)
    for i in reversed(range(n)):
        shifted = d.concat([remainder, d.bit(dividend, i)], signed=False)
        keep = d.logic('logicalNot', d.lt(shifted, divisor_wide))
        remainder = d.sx(d.mux(keep, d.sub(shifted, divisor_wide, m + 1), shifted), m, False)
        bits.append(keep)
    quotient = d.concat(bits, signed=False) if n > 1 else bits[0]
    return d.sx(quotient, n, False), remainder
