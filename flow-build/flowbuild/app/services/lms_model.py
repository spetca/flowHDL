"""Exact integer model of ``flow.lms``, the real-valued LMS adaptive filter (Widrow-Hoff), book equations 2.33-2.35.

    y(n) = sum_k w_k(n) x(n-k)      e(n) = d(n) - y(n)      w_k(n+1) = w_k(n) + mu * e(n) * x(n-k)

All values are integers with implied binary points: data ``x, d, y, e`` have ``fraction`` bits, weights have
``weight_fraction`` bits, and ``mu = 2**-mu_shift``. Variants: ``lms``, ``sign_error`` (e replaced by sgn e),
``sign_data`` (x replaced by sgn x) and ``sign_sign`` (both); ``sgn`` is the sign bit, so zero counts as positive. ``nlms``
divides the step by ``eps + sum x_k^2`` (one integer division per sample, ``q`` fraction bits). ``complex_lms_model`` is the complex
filter: ``y = sum w x``, ``w += mu e conj(x)`` (optionally normalized).
"""


from collections import deque


def _pending(taps, gradient_delay):
    """A separate queue per coefficient, advanced once per accepted sample."""
    return [deque([0] * gradient_delay) for _ in range(taps)]


def round_shift(value, shift, rounding):
    if shift <= 0:
        return value << -shift
    if rounding == 'half_up':
        value += 1 << (shift - 1)
    elif rounding != 'floor':
        raise ValueError('rounding must be floor or half_up')
    return value >> shift


def saturate(value, bits):
    return max(-(1 << (bits - 1)), min((1 << (bits - 1)) - 1, value))


def update_shift(variant, data_fraction, weight_fraction, mu_shift, norm_q=0):
    """Right shift that turns the update product into weight units (NLMS: the product carries ``norm_q`` fraction bits)."""
    fraction = {'lms': 2 * data_fraction, 'sign_error': data_fraction, 'sign_data': data_fraction, 'sign_sign': 0,
                'nlms': norm_q}[variant]
    return fraction + mu_shift - weight_fraction


def ceil_log2(n):
    return (n - 1).bit_length() if n > 1 else 0


def nlms_formats(taps, data_bits, norm_precision, *, complex_data=False):
    """Widths of the energy / normalizer: ``dw`` bits for eps + sum |x|^2, quotient fraction ``q = dw + precision``."""
    dw = 2 * data_bits + ceil_log2(taps) + (2 if complex_data else 1)
    return dw, dw + norm_precision


def lms_model(x, d, *, taps, data_bits, weight_bits, data_fraction=None, weight_fraction=None, mu_shift=6,
              variant='lms', rounding='half_up', initial_weights=None, epsilon_bits=16, norm_precision=10, gradient_delay=0):
    """Run the filter over ``x``/``d``; returns ``(y, e, weights_before_each_update)``."""
    fx = data_bits - 1 if data_fraction is None else data_fraction
    wf = weight_bits - 2 if weight_fraction is None else weight_fraction
    dw, norm_q = nlms_formats(taps, data_bits, norm_precision)
    shift = update_shift(variant, fx, wf, mu_shift, norm_q)
    pending = _pending(taps, gradient_delay)
    w = list(initial_weights or [0] * taps)
    history = [0] * taps
    ys, es, trace = [], [], []
    for xn, dn in zip(x, d):
        history = [xn] + history[:-1]
        y = saturate(round_shift(sum(wk * xk for wk, xk in zip(w, history)), wf, rounding), data_bits)
        e = saturate(dn - y, data_bits)
        ys.append(y), es.append(e), trace.append(list(w))
        sign_e = 1 if e >= 0 else -1
        if variant == 'nlms':
            gain = (1 << norm_q) // ((1 << epsilon_bits) + sum(xk * xk for xk in history))
            e_bar = e * gain
        for k in range(taps):
            xk = history[k]
            sign_x = 1 if xk >= 0 else -1
            if variant == 'lms':
                step = round_shift(e * xk, shift, rounding)
            elif variant == 'nlms':
                step = round_shift(e_bar * xk, shift, rounding)
            elif variant == 'sign_error':
                step = round_shift(sign_e * xk, shift, rounding)
            elif variant == 'sign_data':
                step = round_shift(sign_x * e, shift, rounding)
            else:
                if shift > 0:
                    raise ValueError('sign_sign needs mu_shift <= weight_fraction')
                step = sign_e * sign_x * (1 << -shift)
            pending[k].append(saturate(step, weight_bits))
            w[k] = saturate(w[k] + pending[k].popleft(), weight_bits)
    return ys, es, trace


def complex_lms_model(xr, xi, dr, di, *, taps, data_bits, weight_bits, data_fraction=None, weight_fraction=None, mu_shift=6,
                      variant='lms', rounding='half_up', initial_weights=None, epsilon_bits=16, norm_precision=10, gradient_delay=0):
    """Complex LMS / NLMS over integer real and imaginary streams.

    Returns ``(yr, yi, er, ei, wr_trace, wi_trace)``; the weights are those used to form each output. ``initial_weights`` is a
    list of ``(re, im)`` pairs.
    """
    fx = data_bits - 1 if data_fraction is None else data_fraction
    wf = weight_bits - 2 if weight_fraction is None else weight_fraction
    dw, norm_q = nlms_formats(taps, data_bits, norm_precision, complex_data=True)
    shift = update_shift(variant, fx, wf, mu_shift, norm_q)
    real, imag = _pending(taps, gradient_delay), _pending(taps, gradient_delay)
    wr = [p[0] for p in (initial_weights or [(0, 0)] * taps)]
    wi = [p[1] for p in (initial_weights or [(0, 0)] * taps)]
    hr, hi = [0] * taps, [0] * taps
    out = ([], [], [], [], [], [])
    for a, b, c, dd in zip(xr, xi, dr, di):
        hr, hi = [a] + hr[:-1], [b] + hi[:-1]
        yr = saturate(round_shift(sum(p * q - r * t for p, q, r, t in zip(wr, hr, wi, hi)), wf, rounding), data_bits)
        yi = saturate(round_shift(sum(p * t + r * q for p, q, r, t in zip(wr, hr, wi, hi)), wf, rounding), data_bits)
        er, ei = saturate(c - yr, data_bits), saturate(dd - yi, data_bits)
        for lst, v in zip(out, (yr, yi, er, ei, list(wr), list(wi))):
            lst.append(v)
        if variant == 'nlms':
            gain = (1 << norm_q) // ((1 << epsilon_bits) + sum(p * p + q * q for p, q in zip(hr, hi)))
            br, bi = er * gain, ei * gain
        else:
            br, bi = er, ei
        for k in range(taps):                       # w += mu * e_bar * conj(x)
            dr_ = round_shift(br * hr[k] + bi * hi[k], shift, rounding)
            di_ = round_shift(bi * hr[k] - br * hi[k], shift, rounding)
            real[k].append(saturate(dr_, weight_bits))
            wr[k] = saturate(wr[k] + real[k].popleft(), weight_bits)
            imag[k].append(saturate(di_, weight_bits))
            wi[k] = saturate(wi[k] + imag[k].popleft(), weight_bits)
    return out
