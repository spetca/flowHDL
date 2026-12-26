"""Signal formats as text, spelled as the editor shows them: s16, u8, sQ1.15, csQ1.15 and csQ1.15x4."""
import re

from flow_compiler.signals import Format, fmt

EXAMPLES = "s16, u8, sQ1.15 (16 bits, 15 of them fraction), csQ1.15 for complex, and x4 at the end for four lanes"


def format_text(form: Format) -> str:
    sign = ("c" if form.complex else "") + ("s" if form.signed else "u")
    if form.kind == "float":
        text = f"f{form.width}"
    elif form.fraction or form.kind == "fixed" and not form.complex:
        text = f"{sign}Q{form.width - form.fraction - form.signed}.{form.fraction}"
    else:
        text = f"{sign}{form.width}"
    return text + (f"x{form.lanes}" if form.lanes > 1 else "")


def parse_format(text: str) -> Format:
    match = re.fullmatch(r"(c?)([su])(?:(\d+)|Q(-?\d+)\.(-?\d+))(?:[x×](\d+))?", text.strip(), re.IGNORECASE | re.ASCII)
    if not match:
        raise ValueError(f"'{text}' is not a signal type. Use for example {EXAMPLES}")
    complex_, sign, width, whole, fraction, lanes = match.groups()
    signed = sign.lower() == "s"
    fraction_bits = int(fraction or 0)
    bits = int(width) if width else int(whole) + fraction_bits + signed
    form = fmt(bits, fraction_bits, signed, bool(complex_), int(lanes or 1))
    if not 1 <= bits <= 8192 or form.lanes < 1:
        raise ValueError(f"'{text}' has {bits} bits and {form.lanes} lanes. Use 1 to 8192 bits and at least one lane")
    return form._replace(kind="fixed") if width is None and not complex_ else form
