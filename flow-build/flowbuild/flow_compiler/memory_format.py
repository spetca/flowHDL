"""Storage rules for ROM and RAM. Logical complex RAM uses one unsigned word: I high, Q low."""


def ram_storage_format(port):
    width = port.get('widthValue')
    complex_data = port.get('dataType') == 'complex'
    if type(width) is not int:
        raise ValueError('RAM component width must be an integer')
    if complex_data and not 1 <= width <= 256:
        raise ValueError('Complex RAM supports 1–256 bits per component (2–512 packed bits)')
    return width * (2 if complex_data else 1), False if complex_data else port.get('signed', False)


def resolve_ram_image(words, depth=0):
    """Resolve explicit capacity; zero means legacy capacity from the image length."""
    if type(depth) is not int or not 0 <= depth <= 65536:
        raise ValueError("RAM depth must be an integer from 1 to 65536 (0 preserves legacy image sizing)")
    if not isinstance(words, (list, tuple)) or not 1 <= len(words) <= 65536:
        raise ValueError("RAM initial words must contain 1..65536 exact integers")
    capacity = depth or len(words)
    if len(words) > capacity:
        raise ValueError(f"RAM has {len(words)} initial words but depth is {capacity}; increase Depth or shorten Initial words")
    return list(words) + [0] * (capacity - len(words))


def validate_ram_address(address, depth):
    width = max(1, (depth - 1).bit_length())
    if (address.get("signed") or address.get("dataType", "int") != "int"
            or address.get("fractionBits", 0) or address.get("widthValue") != width):
        raise ValueError(f"RAM depth {depth} requires an unsigned {width}-bit address; "
                         f"received width {address.get('widthValue')}. Change Depth or the address source type")


def validate_rom_image(*, width, words, signed_data=False):
    """Validate at the graph boundary before constructing an Elaboratable."""
    if type(width) is not int or not 1 <= width <= 512 or type(signed_data) is not bool:
        raise ValueError("ROM requires width 1..512 and boolean signed_data")
    if not isinstance(words, (list, tuple)) or not 1 <= len(words) <= 65536 or width * len(words) > 1048576:
        raise ValueError("ROM requires 1..65536 words and at most 1048576 stored bits")
    minimum = -(1 << (width - 1)) if signed_data else 0
    maximum = (1 << (width - int(signed_data))) - 1
    if any(type(value) is not int or not minimum <= value <= maximum for value in words):
        raise ValueError("ROM words must be exact integers representable in the component format")


def validate_ram_config(*, width, words, signed_data=False, mode="read_first"):
    """Validate before creating hardware; shares the ROM component/capacity bound."""
    validate_rom_image(width=width, words=words, signed_data=signed_data)
    if mode not in ("read_first", "write_first", "no_change"):
        raise ValueError("RAM mode must be read_first, write_first, or no_change")
