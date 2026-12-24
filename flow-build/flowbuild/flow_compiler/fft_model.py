"""Exact integer model of the Flow streaming FFT (radix-2 decimation in frequency, single-path delay feedback).

The hardware generator and this model implement the same arithmetic, so tests compare them bit for bit; the model is
in turn compared with ``numpy.fft`` to bound its numerical error. Everything is integer arithmetic.

Stage ``s`` (0-based) has block size ``B = N >> s`` and half-block ``D = B / 2``. For each pair ``a = x[n]``,
``b = x[n + D]``:  ``x[n] <- a + b`` and ``x[n + D] <- (a - b) * W_B^n`` with ``W_B^n = exp(-2j*pi*n/B)``.
With ``scaling='half'`` both butterfly outputs are divided by two (rounded), so the transform equals FFT / N;
with ``scaling='none'`` each stage widens by one bit and the transform is exact apart from twiddle rounding.
The output is in bit-reversed order.
"""
from math import cos, sin, pi


def stages_of(n):
    s = n.bit_length() - 1
    if n < 4 or n != 1 << s:
        raise ValueError('N must be a power of two, at least 4')
    return s


def twiddle_table(n, stage, twiddle_bits):
    """Integer twiddles ``(cos, -sin)`` of ``W_B^k``, ``k = 0..D-1``, scaled by ``2**(twiddle_bits - 2)``."""
    block = n >> stage
    scale = 1 << (twiddle_bits - 2)
    rows = []
    for k in range(block // 2):
        angle = 2 * pi * k / block
        rows.append((round(cos(angle) * scale), -round(sin(angle) * scale)))
    return rows


def round_shift(value, shift, rounding):
    """``value / 2**shift`` rounded: ``floor`` or ``half_up`` (add one half, floor)."""
    if shift <= 0:
        return value << -shift
    if rounding == 'half_up':
        value += 1 << (shift - 1)
    elif rounding != 'floor':
        raise ValueError('rounding must be floor or half_up')
    return value >> shift


def saturate(value, bits):
    low, high = -(1 << (bits - 1)), (1 << (bits - 1)) - 1
    return max(low, min(high, value))


def stage_widths(n, data_bits, scaling):
    """Word width at the input of every stage and at the output."""
    count = stages_of(n)
    return [data_bits + (s if scaling == 'none' else 0) for s in range(count + 1)]


def fft_model(re, im, *, data_bits, twiddle_bits, scaling='half', rounding='half_up', inverse=False):
    """Bit-reversed-order transform of one frame. ``re``/``im`` are integer lists of length N."""
    n = len(re)
    count = stages_of(n)
    widths = stage_widths(n, data_bits, scaling)
    if inverse:
        re, im = list(im), list(re)
    else:
        re, im = list(re), list(im)
    for s in range(count):
        block = n >> s
        half = block // 2
        table = twiddle_table(n, s, twiddle_bits)
        w_out = widths[s + 1]
        for base in range(0, n, block):
            for k in range(half):
                ar, ai, br, bi = re[base + k], im[base + k], re[base + k + half], im[base + k + half]
                sr, si, dr, di = ar + br, ai + bi, ar - br, ai - bi
                if scaling == 'half':
                    sr, si, dr, di = (saturate(round_shift(v, 1, rounding), w_out) for v in (sr, si, dr, di))
                wr, wi = table[k]
                if (wr, wi) == (1 << (twiddle_bits - 2), 0):
                    pr, pi_ = dr, di
                else:
                    pr = round_shift(dr * wr - di * wi, twiddle_bits - 2, rounding)
                    pi_ = round_shift(dr * wi + di * wr, twiddle_bits - 2, rounding)
                    pr, pi_ = saturate(pr, w_out), saturate(pi_, w_out)
                re[base + k], im[base + k] = sr, si
                re[base + k + half], im[base + k + half] = pr, pi_
    if inverse:
        re, im = im, re
    return re, im


def bit_reverse(index, bits):
    return int(format(index, f'0{bits}b')[::-1], 2)


def natural_order(values):
    bits = stages_of(len(values))
    return [values[bit_reverse(i, bits)] for i in range(len(values))]
