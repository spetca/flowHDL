"""Write typed hardware operations as Amaranth statements."""
from functools import singledispatch
from itertools import groupby

from flow_compiler.hardware import (Assign, Check, Constant, External, Lookup, Memory, Net, Operation, Register, Select, Shape,
                                    Slice, Value)

FUNCTIONS = {"mux": "Mux", "cat": "Cat"}
READINGS = {"signed": "as_signed", "unsigned": "as_unsigned"}


def shape_text(shape: Shape) -> str:
    return f"{'signed' if shape.signed else 'unsigned'}({shape.width})"


def text(value: Value, nested: bool = False) -> str:
    """The Amaranth expression. Its shape is the one that the value states, since Amaranth uses the same rules."""
    match value:
        case Net(name=name):
            return name
        case Constant(shape=shape, value=number):
            return f"Const({number}, {shape_text(shape)})"
        case Slice(source=source, start=start, stop=stop):
            return f"{text(source, True)}[{start}:{stop}]"
        case Operation(kind=kind, inputs=inputs) if kind in FUNCTIONS:
            return f"{FUNCTIONS[kind]}({', '.join(map(text, inputs))})"
        case Operation(kind=kind, inputs=(source,)) if kind in READINGS:
            return f"{text(source, True)}.{READINGS[kind]}()"
        case Operation(kind=kind, inputs=(source,)):
            result = f"{kind}{text(source, True)}"
        case Operation(kind=kind, inputs=(left, right)):
            result = f"{text(left, True)} {kind} {text(right, True)}"
        case _:
            raise ValueError(f"{type(value).__name__} is not an Amaranth expression")
    return f"({result})" if nested else result


@singledispatch
def _lines(item, simulation: bool, block: dict) -> list[str]:
    raise ValueError(f"No Amaranth form for {type(item).__name__}")


@_lines.register
def _(item: Assign, simulation, block):
    if not isinstance(item.value, Select):
        return [f"m.d.comb += {item.target.name}.eq({text(item.value)})"]
    lines = [f"with m.Switch({text(item.value.selector)}):"]
    for index, case in enumerate(item.value.cases):
        lines += [f"    with m.Case({index}):", f"        m.d.comb += {item.target.name}.eq({text(case)})"]
    return [*lines, "    with m.Default():", f"        m.d.comb += {item.target.name}.eq(0)"]


def _register_lines(items: list[Register]) -> list[str]:
    """Registers with the same controls."""
    enable, reset = items[0].enable, items[0].reset
    lines = []
    if reset is not None:
        lines = [f"with m.If({text(reset)}):", *(f"    m.d.sync += {item.target.name}.eq({item.reset_value})" for item in items)]
    if enable is not None:
        lines.append(f"with m.{'If' if reset is None else 'Elif'}({text(enable)}):")
    elif reset is not None:
        lines.append("with m.Else():")
    indent = "    " if lines else ""
    return lines + [f"{indent}m.d.sync += {item.target.name}.eq({text(item.value)})" for item in items]


@_lines.register
def _(item: Lookup, simulation, block):
    width = item.outputs[0][0].shape.width
    lines = [f"{item.name} = Memory(width={width}, depth={item.depth}, init={item.contents})"]
    for index, (target, address) in enumerate(item.outputs):
        port = f"{item.name}_read_{index}"
        lines += [f"m.submodules.{port} = {port} = {item.name}.read_port(domain='comb')",
                  f"m.d.comb += [{port}.addr.eq({text(address)}), {target.name}.eq({port}.data)]"]
    return lines


@_lines.register
def _(item: Memory, simulation, block):
    name = item.name
    options = ", ".join(f"{key}={value!r}" for key, value in item.options.items())
    lines = [f"{name} = {item.kernel}({options})", f"m.submodules.{name} = {name}",
             *(f"m.d.comb += {name}.{port}.eq({text(value)})" for port, value in item.inputs)]
    if simulation:
        if item.writable:
            lines.append(f"self._memories[{name!r}] = {name}.memory.data")
        if item.collision:
            lines.append(f"self._fault_sigs[{block['id']!r}] = ({name}.{item.collision}, {block['name']!r})")
        for suffix, attribute in item.registers:
            lines += [f"self.{table}[{name + '_' + suffix!r}] = {name}.{attribute}" for table in ("_sigs", "_state_sigs")]
    return lines


@_lines.register
def _(item: External, simulation, block):
    ports = [*(f"i_{port}={text(value)}" for port, value in item.inputs), *(f"o_{port}={target.name}" for port, target in item.outputs),
             "i_clk=ClockSignal()", "i_rst_n=~self.rst"]
    return [f"{item.name} = Instance({item.module!r},", *(f"    {port}," for port in ports), ")",
            f"m.submodules.{item.name} = {item.name}"]


@_lines.register
def _(item: Check, simulation, block):
    if not simulation:
        return ["# Checked in simulation only"]
    # A local variable could take the name of a wire, so the signal has none.
    entry = f"self._assertions[{block['id']!r}]"
    return [f"{entry} = (Signal(), {block['name']!r}, {item.message!r})", f"m.d.comb += {entry}[0].eq({text(item.holds)})"]


def amaranth_lines(operations: list, outputs: set[str], simulation: bool, block: dict) -> list[str]:
    """
    The statements for `elaborate`, without indentation. They declare every signal that is not in `outputs`.

    For a simulation, they also list each register, so that a session can be saved and continued.
    """
    lines = []
    for item in operations:
        for target in item.writes:
            initial = item.initial if isinstance(item, Register) else 0
            if target.name not in outputs and not isinstance(item, Memory):
                lines.append(f"{target.name} = Signal({shape_text(target.shape)}, init={initial}, name={target.name!r})")
                if simulation and isinstance(item, Register):
                    lines.append(f"self._sigs[{target.name!r}] = {target.name}")
            if simulation and isinstance(item, Register):
                lines.append(f"self._state_sigs[{target.name!r}] = {target.name}")
    controls = lambda item: (item.enable, item.reset) if isinstance(item, Register) else id(item)  # noqa: E731
    for _, group in groupby(operations, controls):
        group = list(group)
        lines += _register_lines(group) if isinstance(group[0], Register) else _lines(group[0], simulation, block)
    return lines
