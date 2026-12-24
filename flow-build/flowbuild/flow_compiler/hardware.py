"""
Typed hardware operations: what each block of a validated design does, before any HDL is written.

A block lowers to a list of operations. They are data that a pass can read, and only the printer writes Amaranth.
Three things still name what the printer finds elsewhere: the class of a ``Memory``, the contents of a ``Lookup`` and
the net ``self.rst``, which is the design's reset. The first pass they have to serve is automatic pipelining. This is what it needs from the compiler,
and where it finds it:

1. Every combinational operation on its own, with the shape of its operands and its result. They decide how slow the
   operation is, and the most bits that a register at that place stores. A long sum states more bits than it can
   use, because each addition adds one. -> ``Operation``, ``Shape``
2. Every register, with its next value, clock enable, reset and initial value. A register may only be added to a path
   together with the same enable, and its initial value decides what the design shows in its first clocks.
   -> ``Register``
3. The places where no register can go: inside a memory, a black box or a lookup table. A memory states the clocks
   that it takes. -> ``Memory``, ``External``, ``Lookup``
4. What each operation reads and writes, so that paths and feedback loops are known within a block. A register in a
   loop changes what the loop computes, so a pass has to leave loops alone. -> ``Net``, ``reads``
5. The block that an operation comes from, because the designer sees a preview on the graph and can undo it.
   -> ``BlockHardware.path``

The graph connects blocks and subsystems. There is one clock, so no operation names it.

Nothing changes operations yet. A pass can add a Delay block between two blocks of the graph today: ``alignment`` then
reports what else has to be delayed, and the module gets its clock. To add a register to an operation inside a block,
the compiler has to do three more things:

- accept changed operations. ``design_hardware`` only reports them, and the generator lowers the design itself.
- give a module a clock because of its operations. Today the block catalog decides it (``has_sequential_blocks``), so
  a register in a combinational module would never change.
- count the latency of a block from its operations. ``alignment`` reads it from the catalog, so it would miss the
  register and call its paths aligned.
"""
from __future__ import annotations

from collections.abc import Iterator
from dataclasses import dataclass, field
from typing import NamedTuple


class Shape(NamedTuple):
    width: int
    signed: bool = False


BIT = Shape(1)


def _common(*shapes: Shape) -> Shape:
    """The smallest shape that holds every value of all of them."""
    signed = any(shape.signed for shape in shapes)
    return Shape(max(shape.width + (signed and not shape.signed) for shape in shapes), signed)


@dataclass(frozen=True)
class Value:
    """An expression. Every operator is exact: its result has room for each value that it can take."""
    shape: Shape

    @property
    def operands(self) -> tuple[Value, ...]:
        return ()

    def __add__(self, other):
        common = _common(self.shape, _value(other).shape)
        return Operation(Shape(common.width + 1, common.signed), "+", (self, _value(other)))

    def __sub__(self, other):
        return Operation(Shape(_common(self.shape, _value(other).shape).width + 1, True), "-", (self, _value(other)))

    def __mul__(self, other):
        other = _value(other)
        return Operation(Shape(self.shape.width + other.shape.width, self.shape.signed or other.shape.signed), "*", (self, other))

    def __neg__(self):
        return Operation(Shape(self.shape.width + 1, True), "-", (self,))

    def __invert__(self):
        return Operation(self.shape, "~", (self,))

    def __and__(self, other):
        return self._bitwise("&", other)

    def __or__(self, other):
        return self._bitwise("|", other)

    def __xor__(self, other):
        return self._bitwise("^", other)

    def _bitwise(self, kind, other):
        return Operation(_common(self.shape, _value(other).shape), kind, (self, _value(other)))

    def __lshift__(self, amount):
        amount = _value(amount)
        return Operation(Shape(self.shape.width + (1 << amount.shape.width) - 1, self.shape.signed), "<<", (self, amount))

    def __rshift__(self, amount):
        return Operation(self.shape, ">>", (self, _value(amount)))

    def __getitem__(self, bits: slice):
        """Bits from `start` up to, but not including, `stop`."""
        start, stop, _ = bits.indices(self.shape.width)
        return Slice(Shape(max(stop - start, 0)), self, start, stop)

    def as_signed(self):
        return Operation(Shape(self.shape.width, True), "signed", (self,))

    def as_unsigned(self):
        return Operation(Shape(self.shape.width), "unsigned", (self,))


@dataclass(frozen=True)
class Net(Value):
    """A named signal. The name is unique in its module; the ports of a child or a memory contain a dot."""
    name: str


@dataclass(frozen=True)
class Constant(Value):
    value: int


@dataclass(frozen=True)
class Operation(Value):
    """
    + - * ~ & | ^ << >> and the comparisons, with one operand for a sign change. `signed` and `unsigned` read the same
    bits differently, `cat` joins its operands with the first in the low bits, and `mux` is (condition, if set, if not).
    """
    kind: str
    inputs: tuple[Value, ...]

    @property
    def operands(self):
        return self.inputs


@dataclass(frozen=True)
class Slice(Value):
    source: Value
    start: int
    stop: int

    @property
    def operands(self):
        return (self.source,)


@dataclass(frozen=True)
class Select(Value):
    """
    `cases[selector]`, or zero if there is no such case. Wide enough for each of them. It has to be the whole value of
    an ``Assign``: to use it elsewhere, assign it to a net first.
    """
    selector: Value
    cases: tuple[Value, ...]

    @property
    def operands(self):
        return self.selector, *self.cases


def _value(value: Value | int) -> Value:
    return value if isinstance(value, Value) else constant(value)


def constant(value: int, shape: Shape | None = None) -> Constant:
    return Constant(shape or Shape(max(1, (value if value >= 0 else ~value).bit_length() + (value < 0)), value < 0), value)


COMPARISONS = ("==", "!=", "<", "<=", ">", ">=")


def compare(kind: str, left: Value, right: Value | int) -> Operation:
    """Compare as numbers, also if only one of them is signed."""
    if kind not in COMPARISONS:
        raise ValueError(f"Unsupported comparison {kind!r}")
    return Operation(BIT, kind, (left, _value(right)))


def mux(condition: Value, then: Value | int, otherwise: Value | int) -> Operation:
    then, otherwise = _value(then), _value(otherwise)
    return Operation(_common(then.shape, otherwise.shape), "mux", (condition, then, otherwise))


def cat(*parts: Value) -> Operation:
    return Operation(Shape(sum(part.shape.width for part in parts)), "cat", parts)


def select(selector: Value, cases: list[Value]) -> Select:
    return Select(_common(BIT, *(case.shape for case in cases)), selector, tuple(cases))


@dataclass(frozen=True)
class Assign:
    """Combinational. A target that is narrower than its value keeps the low bits."""
    target: Net
    value: Value

    reads = property(lambda self: (self.value,))
    writes = property(lambda self: (self.target,))


@dataclass(frozen=True)
class Register:
    """Takes `value` on each clock edge where `enable` is set. `reset` comes first, and the design's reset before both."""
    target: Net
    value: Value
    initial: int = 0  # After configuration and after the design's reset.
    enable: Value | None = None
    reset: Value | None = None
    reset_value: int = 0

    reads = property(lambda self: tuple(item for item in (self.value, self.enable, self.reset) if item is not None))
    writes = property(lambda self: (self.target,))


@dataclass(frozen=True)
class Lookup:
    """Reads a table without a clock. `contents` is a Python expression, because a table can be long."""
    name: str
    contents: str
    depth: int
    outputs: tuple[tuple[Net, Value], ...]  # Each word that is read, and its address.

    reads = property(lambda self: tuple(address for _, address in self.outputs))
    writes = property(lambda self: tuple(target for target, _ in self.outputs))


@dataclass(frozen=True)
class Memory:
    """A ROM or RAM with registers of its own. Its output follows an address `latency` clocks later."""
    name: str
    kernel: str  # The class in memory_primitives that implements it.
    options: dict
    inputs: tuple[tuple[str, Value], ...]
    outputs: tuple[Net, ...]
    registers: tuple[tuple[str, str], ...]  # Name and attribute of each register that a simulation saves.
    writable: bool
    collision: str | None = None  # The attribute that reports two writes to one word.
    latency: int = 1

    reads = property(lambda self: tuple(value for _, value in self.inputs))
    writes = property(lambda self: self.outputs)


@dataclass(frozen=True)
class External:
    """
    An instance of a module that the designer supplies. Nothing is known about its inside. It also gets the clock and
    the design's reset, whether it uses them or not.
    """
    name: str
    module: str
    inputs: tuple[tuple[str, Value], ...]
    outputs: tuple[tuple[str, Net], ...]

    reads = property(lambda self: tuple(value for _, value in self.inputs))
    writes = property(lambda self: tuple(target for _, target in self.outputs))


@dataclass(frozen=True)
class Check:
    """Stops a simulation when `holds` is false. It is not hardware."""
    holds: Value
    message: str

    reads = property(lambda self: (self.holds,))
    writes = ()


Statement = Assign | Register | Lookup | Memory | External | Check


@dataclass(frozen=True)
class BlockHardware:
    """The operations of one block. Their nets are those of the module that contains it."""
    path: tuple[str, ...]  # Node IDs from the top of the design.
    inputs: tuple[Net, ...]
    outputs: tuple[Net, ...]
    operations: list[Statement] = field(default_factory=list)


def walk(value: Value) -> Iterator[Value]:
    """The value and everything that it is computed from, up to named signals."""
    pending = [value]
    while pending:
        value = pending.pop()
        yield value
        pending.extend(value.operands)
