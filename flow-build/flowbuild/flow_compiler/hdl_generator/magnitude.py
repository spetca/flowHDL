"""The magnitude of a complex number, as a combinational integer square root that finds two bits per stage."""
from flow_compiler.hardware import Assign, Net, Shape, compare, constant, mux


def magnitude(signal, real: Net, imag: Net, output: Net) -> list:
    """`signal` creates a named signal of the block."""
    width = real.shape.width + (not real.shape.signed)
    room = Shape(2 * width + 2)
    square = signal("square", Shape(2 * width))
    operations = [Assign(square, real * real + imag * imag)]
    root = remainder = constant(0)
    for stage, low in enumerate(reversed(range(0, 2 * width, 2))):
        shifted, trial, rest = (signal(f"{stage}_{name}", room) for name in ("shift", "trial", "rem"))
        found = signal(f"{stage}_root", Shape(width))
        fits = compare(">=", shifted, trial)
        operations += [Assign(shifted, remainder << 2 | square[low:low + 2]), Assign(trial, root << 2 | 1),
                       Assign(rest, mux(fits, shifted - trial, shifted)), Assign(found, mux(fits, root << 1 | 1, root << 1))]
        root, remainder = found, rest
    return [*operations, Assign(output, root)]
