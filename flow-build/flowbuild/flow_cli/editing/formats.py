"""Signal formats as text: s16, u8, s16.15 (16 bits, 15 of them fraction), cs16.15 (complex) and cs16.15x4 (four lanes).

The editor labels types in Q notation. That leaves open if the sign bit counts: a signed Q1.15 has 16 or 17 bits. Here a
wrong guess would become a wrong port in the Verilog, so this notation states the total width.
"""
import re

from flow_compiler.signals import Format, fmt

EXAMPLES = "s16, u8, s16.15 (16 bits in total, 15 of them fraction), cs16.15 for complex, and x4 at the end for four lanes"


def format_text(form: Format) -> str:
    if form.kind == "float":
        text = f"f{form.width}"
    else:
        text = f"{'s' if form.signed else 'u'}{form.width}"
        if form.fraction or form.kind == "fixed" and not form.complex:
            text += f".{form.fraction}"
    return ("c" if form.complex else "") + text + (f"x{form.lanes}" if form.lanes > 1 else "")


def parse_format(text: str) -> Format:
    if re.match(r"c?[su]Q", text.strip(), re.IGNORECASE):
        raise ValueError(f"'{text}' leaves open if the sign bit counts. Give the total width and the fraction bits, such as s16.15")
    match = re.fullmatch(r"(c?)([su])(\d+)(?:\.(-?\d+))?(?:[x×](\d+))?", text.strip(), re.IGNORECASE | re.ASCII)
    if not match:
        raise ValueError(f"'{text}' is not a signal type. Use for example {EXAMPLES}")
    complex_, sign, width, fraction, lanes = match.groups()
    form = fmt(int(width), int(fraction or 0), sign.lower() == "s", bool(complex_), int(lanes or 1))
    if not 1 <= form.width <= 8192 or form.lanes < 1:
        raise ValueError(f"'{text}' has {form.width} bits and {form.lanes} lanes. Use 1 to 8192 bits and at least one lane")
    return form._replace(kind="fixed") if fraction is not None and not complex_ else form
