"""A tiny expression layer over GraphBuilder for generators that are mostly wiring of registers, muxes and arithmetic.

Registers can be declared before they are defined so feedback loops close naturally; arithmetic helpers insert the
sign/zero extension and wrap-around truncation that fixed-width hardware does implicitly.
"""
from flow_compiler.dsp_graphs import fmt


class Dsl:
    def __init__(self, g, signed=True, prefix=''):
        self.g, self.n, self.regs, self.cache = g, 0, {}, {}
        self.signed, self.prefix = signed, prefix

    def uid(self, prefix):
        self.n += 1
        return f'{self.prefix}{prefix}_{self.n}'

    def _out(self, node, shape):
        return (node[0], 'dout_0', shape)

    def const(self, value, width, signed=None):
        signed = self.signed if signed is None else signed
        key = ('c', value, width, signed)
        if key not in self.cache:
            shape = fmt(width, 0, signed)
            self.cache[key] = self._out(self.g.node(self.uid('const'), 'constant', [], shape, params={'value': value}), shape)
        return self.cache[key]

    def declare(self, name, width, signed=None):
        signed = self.signed if signed is None else signed
        name = self.prefix + name
        self.regs[name] = (name, 'dout_0', fmt(width, 0, signed))
        return self.regs[name]

    def reg(self, name, src, enable=None, init=0, depth=1):
        """Define a previously declared register (or FIFO of ``depth`` enable-gated shifts)."""
        name = self.prefix + name
        handle = self.regs[name]
        sources, names = ([src], ['din_0']) if enable is None else ([src, enable], ['din_0', 'enable'])
        self.g.node(name, 'delay', sources, handle[2], params={
            'delay': depth, 'initialValue': init, 'useClockEnable': enable is not None, 'useLocalReset': False},
            input_names=names)

    def sx(self, a, width, signed=None):
        signed = self.signed if signed is None else signed
        """Sign-extend (or truncate, wrapping) to ``width`` bits."""
        if a[2]['widthValue'] == width and a[2]['signed'] == signed:
            return a
        shape = fmt(width, 0, signed)
        node = self.g.node(self.uid('resize'), 'quantize', [a], shape, params={'rounding': 'floor', 'overflow': 'wrap'},
                           outputs=[('dout_0', shape), ('overflow', fmt(1, 0, False))])
        return self._out(node, shape)

    def bits(self, a, hi, lo, signed=None):
        signed = self.signed if signed is None else signed
        shape = fmt(hi - lo + 1, 0, signed)
        return self._out(self.g.node(self.uid('slice'), 'bitSlice', [a], shape, params={'hi': hi, 'lo': lo}), shape)

    def bit(self, a, i):
        return self.bits(a, i, i, signed=False)

    def concat(self, parts, signed=None):
        signed = self.signed if signed is None else signed
        if len(parts) > 16:                                   # bitConcat takes at most 16 inputs: concatenate in chunks
            groups = [parts[i:i + 16] for i in range(0, len(parts), 16)]
            chunks = [self.concat(c, signed=False) if len(c) > 1 else c[0] for c in groups]
            return self.concat(chunks, signed=signed)
        width = sum(p[2]['widthValue'] for p in parts)
        shape = fmt(width, 0, signed)
        # bitConcat treats din_0 as the most significant part; parts are unsigned bit fields.
        fields = [self.sx(p, p[2]['widthValue'], False) for p in parts]
        return self._out(self.g.node(self.uid('concat'), 'bitConcat', fields, shape, params={'numInputs': len(parts)}), shape)

    def arith(self, kind, a, b, width):
        a, b = self.sx(a, width), self.sx(b, width)
        shape = fmt(width + 1, 0, self.signed)       # full precision, then wrap back to ``width`` bits
        return self.sx(self._out(self.g.node(self.uid(kind), kind, [a, b], shape), shape), width)

    def add(self, a, b, width): return self.arith('adder', a, b, width)
    def sub(self, a, b, width): return self.arith('subtractor', a, b, width)

    def mul(self, a, b):
        shape = fmt(a[2]['widthValue'] + b[2]['widthValue'], 0, self.signed)
        return self._out(self.g.node(self.uid('mult'), 'multiplier', [a, b], shape), shape)

    def mux(self, sel, one, zero):
        shape = one[2]
        node = self.g.node(self.uid('mux'), 'mux2', [sel, one, zero], shape, input_names=['sel', 'din_0', 'din_1'])
        return self._out(node, shape)

    def logic(self, kind, *items):
        bit = fmt(1, 0, False)
        out = items[0]
        if kind == 'logicalNot':
            return self._out(self.g.node(self.uid(kind), kind, [out], bit), bit)
        for item in items[1:]:
            out = self._out(self.g.node(self.uid(kind), kind, [out, item], bit), bit)
        return out

    def eq_const(self, a, value):
        key = ('eq', a[0], value)
        if key not in self.cache:
            bit = fmt(1, 0, False)
            k = self.const(value, a[2]['widthValue'], False)
            self.cache[key] = self._out(self.g.node(self.uid('is'), 'compare', [a, k], bit, params={'operation': 'eq'}), bit)
        return self.cache[key]

    def one_of(self, a, values):
        return self.logic('logicalOr', *[self.eq_const(a, v) for v in values]) if len(values) > 1 else self.eq_const(a, values[0])

    def lt(self, a, b):
        """Unsigned/signed less-than of two equal-kind values as one bit."""
        bit = fmt(1, 0, False)
        return self._out(self.g.node(self.uid('lt'), 'compare', [a, b], bit, params={'operation': 'lt'}), bit)

    def ge(self, a, b):
        return self.logic('logicalNot', self.lt(a, b))

    def bitwise(self, kind, *items):
        """Bitwise logicalAnd/Or/Xor/Not across whole words (same width and signedness as the first operand)."""
        shape = items[0][2]
        out = items[0]
        if kind == 'logicalNot':
            return self._out(self.g.node(self.uid(kind), kind, [out], shape), shape)
        for item in items[1:]:
            out = self._out(self.g.node(self.uid(kind), kind, [out, item], shape), shape)
        return out

    def shift_right(self, v, amount, rounding='floor'):
        """``v / 2**amount`` (floor, or round half up); zero-pads on the right when ``amount`` is negative."""
        width = v[2]['widthValue']
        if amount < 0:
            return self.concat([v, self.const(0, -amount, False)], signed=v[2]['signed'])
        if amount == 0:
            return v
        if rounding == 'half_up' and amount > width:
            return self.const(0, width, v[2]['signed'])  # Every value is within half an output step of zero.
        if rounding == 'half_up':
            v = self.add(self.sx(v, width + 1), self.const(1 << (amount - 1), width + 1), width + 1)
            width += 1
        return self.bits(v, width - 1, min(amount, width - 1), v[2]['signed'])

    def saturate(self, v, width, signed=True):
        shape = fmt(width, 0, signed)
        node = self.g.node(self.uid('sat'), 'quantize', [v], shape, params={'rounding': 'floor', 'overflow': 'saturate'},
                           outputs=[('dout_0', shape), ('overflow', fmt(1, 0, False))])
        return self._out(node, shape)
