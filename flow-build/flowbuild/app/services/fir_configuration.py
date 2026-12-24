"""Exact coefficient quantization shared by preflight and hardware lowering."""
from fractions import Fraction
import re


def resolve_fir_coefficients(params):
    # Validation reports malformed entries separately.
    values = {p['id']: p.get('value') for p in params if isinstance(p, dict) and isinstance(p.get('id'), str)}
    text = values.get('coefficients', '1,2,3')
    if not isinstance(text, str) or len(text) > 8192:
        raise ValueError('FIR coefficients must be a bounded comma-separated list')
    pieces = [p.strip() for p in text.split(',')]
    modern = 'coefficientFractionBits' in values
    if not modern:
        count = values.get('tapCount', 3)
        if type(count) is not int or not 2 <= count <= 64:
            raise ValueError('FIR tapCount must be an integer between 2 and 64')
        if any(not re.fullmatch(r'[+-]?\d+', p) for p in pieces):
            raise ValueError('FIR coefficients must be comma-separated integers')
        if len(pieces) != count:
            raise ValueError(f'FIR tapCount ({count}) must match the number of coefficients ({len(pieces)})')
        return [int(p) for p in pieces], 0, False
    width = values.get('coefficientWidth', 18)
    frac = values['coefficientFractionBits']
    if type(width) is not int or not 2 <= width <= 64 or type(frac) is not int or not 0 <= frac < width:
        raise ValueError('FIR coefficient format requires width 2–64 and fraction bits 0–(width−1)')
    if not 2 <= len(pieces) <= 64:
        raise ValueError('FIR requires 2–64 coefficients; tap count follows the list')
    if any(len(p) > 96 or not re.fullmatch(r'[+-]?(?:\d+(?:\.\d*)?|\.\d+)', p) for p in pieces):
        raise ValueError('FIR coefficients must be comma-separated finite decimal values')
    # Fraction.__round__ implements exact nearest-even, including negative ties.
    coefficients = [round(Fraction(p) * (1 << frac)) for p in pieces]
    if any(not -(1 << (width-1)) <= c < (1 << (width-1)) for c in coefficients):
        raise ValueError('FIR coefficient exceeds the signed coefficient format after quantization')
    return coefficients, frac, coefficients == coefficients[::-1]
