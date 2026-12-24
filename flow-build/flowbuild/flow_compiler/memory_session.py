"""Exact, bounded state transport for generated registers and RAM."""
import re


def exact_value(value, shape):
    # Internal DSP registers may be wider than one 512-bit memory component.
    decimal_limit = (shape.width * 30103 + 99999) // 100000 + int(shape.signed)
    if not isinstance(value, str) or len(value) > decimal_limit or not re.fullmatch(r"0|-?[1-9][0-9]*", value):
        raise ValueError("Simulation session values must be canonical decimal strings")
    number = int(value)
    minimum = -(1 << (shape.width - 1)) if shape.signed else 0
    maximum = (1 << (shape.width - int(shape.signed))) - 1
    if not minimum <= number <= maximum:
        raise ValueError("Simulation session value exceeds its hardware width")
    return number


def validate_memory_session(dut, session, revision):
    memories = dut._memories
    if sum(memory.depth * memory.shape.width for memory in memories.values()) > 1048576 or sum(memory.depth for memory in memories.values()) > 65536:
        raise ValueError("Interactive RAM sessions are limited to 1048576 bits and 65536 total words")
    if session is None:
        return
    if session.get("version") == 1 and not memories and "memories" not in session:
        # Read legacy register payloads once. The next response always uses v2.
        for name, value in session["values"].items():
            if name not in dut._state_sigs or type(value) is not int:
                raise ValueError("Invalid legacy register state. Clear simulation state and restart.")
            exact_value(str(value), dut._state_sigs[name].shape())
        return
    if session.get("version") != 2 or session.get("designRevision") != revision:
        raise ValueError("Simulation session design changed or uses an old state format; clear simulation state")
    if set(session["values"]) != set(dut._state_sigs):
        raise ValueError("Simulation session must contain every declared register and no unknown registers")
    images = session.get("memories")
    if not isinstance(images, dict) or set(images) != set(memories):
        raise ValueError("Simulation session must contain every memory and no unknown memories")
    for name, signal in dut._state_sigs.items():
        exact_value(session["values"][name], signal.shape())
    for name, memory in memories.items():
        words = images[name]
        if not isinstance(words, list) or len(words) != memory.depth:
            raise ValueError("Simulation session memory depth mismatch")
        for value in words:
            exact_value(value, memory.shape)


def restore_memory_session(ctx, dut, session):
    if session is not None:
        for name, value in session["values"].items():
            ctx.set(dut._state_sigs[name], int(value))
        for name, words in session.get("memories", {}).items():
            for index, value in enumerate(words):
                ctx.set(dut._memories[name][index], int(value))


def capture_memory_session(ctx, dut, revision):
    return {
        "format": "flow-sim-state", "version": 2, "designRevision": revision,
        "values": {name: str(ctx.get(signal)) for name, signal in dut._state_sigs.items()},
        "memories": {name: [str(ctx.get(memory[index])) for index in range(memory.depth)]
                     for name, memory in dut._memories.items()},
    }
