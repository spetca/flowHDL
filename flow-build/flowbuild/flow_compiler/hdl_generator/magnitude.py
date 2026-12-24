"""Emit a combinational radix-4 restoring integer square root datapath."""
def magnitude_lines(stem, real, imag, output, width, signed_input):
    result_width = width if signed_input else width + 1
    shape = f'signed({width})' if signed_input else str(width)
    lines = [f'{stem}_i = Signal({shape})', f'{stem}_q = Signal({shape})',
             f'm.d.comb += [{stem}_i.eq({real}), {stem}_q.eq({imag})]',
             f'{stem}_square = Signal({2*result_width})',
             f'm.d.comb += {stem}_square.eq({stem}_i * {stem}_i + {stem}_q * {stem}_q)']
    root, remainder = 'Const(0)', 'Const(0)'
    for stage, pair in enumerate(reversed(range(result_width))):
        prefix = f'{stem}_{stage}'
        lines.extend([
            f'{prefix}_shift = Signal({2*result_width+2})',
            f'{prefix}_trial = Signal({2*result_width+2})',
            f'{prefix}_root = Signal({result_width})',
            f'{prefix}_rem = Signal({2*result_width+2})',
            f'm.d.comb += {prefix}_shift.eq(({remainder} << 2) | {stem}_square[{pair*2}:{pair*2+2}])',
            f'm.d.comb += {prefix}_trial.eq(({root} << 2) | 1)',
            f'with m.If({prefix}_shift >= {prefix}_trial):',
            f'    m.d.comb += [{prefix}_rem.eq({prefix}_shift - {prefix}_trial), {prefix}_root.eq(({root} << 1) | 1)]',
            'with m.Else():',
            f'    m.d.comb += [{prefix}_rem.eq({prefix}_shift), {prefix}_root.eq({root} << 1)]',
        ])
        root, remainder = f'{prefix}_root', f'{prefix}_rem'
    lines.append(f'm.d.comb += {output}.eq({root})')
    return lines
