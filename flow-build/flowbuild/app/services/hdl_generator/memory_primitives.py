"""Synthesizable synchronous memory kernels shared by export and simulation."""
from amaranth import Elaboratable, Module, Signal, Mux, signed, unsigned
from amaranth.lib.memory import Memory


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


class SynchronousROM(Elaboratable):
    """One enabled synchronous read, II=1, one edge of read latency.

    Words are raw component integers. Out-of-range addresses return zero on the
    next enabled edge. Reset clears the output, never the immutable table.
    A disabled read holds the output. Reset takes priority over enable.
    """

    def __init__(self, *, width, words, signed_data=False):
        validate_rom_image(width=width, words=words, signed_data=signed_data)
        self.words = tuple(words)
        self.shape = signed(width) if signed_data else unsigned(width)
        self.addr = Signal(max(1, (len(words) - 1).bit_length()))
        self.enable = Signal(init=1)
        self.reset = Signal()
        self.data = Signal(self.shape)
        self.memory = Memory(shape=self.shape, depth=len(self.words), init=self.words)
        self.read = self.memory.read_port(domain="sync")
        self.valid = Signal(init=0)

    def ports(self):
        return [self.addr, self.enable, self.reset, self.data]

    def elaborate(self, platform):
        m = Module()
        memory = self.memory
        read = self.read
        m.submodules.memory = memory
        valid = self.valid
        m.d.comb += [read.addr.eq(self.addr), read.en.eq(self.enable & ~self.reset),
                     self.data.eq(Mux(valid, read.data, 0))]
        with m.If(self.reset):
            m.d.sync += valid.eq(0)
        with m.Elif(self.enable):
            m.d.sync += valid.eq(self.addr < len(self.words))
        return m


def validate_ram_config(*, width, words, signed_data=False, mode="read_first"):
    """Validate before creating hardware; shares the ROM component/capacity bound."""
    validate_rom_image(width=width, words=words, signed_data=signed_data)
    if mode not in ("read_first", "write_first", "no_change"):
        raise ValueError("RAM mode must be read_first, write_first, or no_change")


class SinglePortRAM(Elaboratable):
    """Shared-address synchronous RAM, latency=1 and II=1.

    ``enable`` gates both accesses. Reset overrides enable, clears only the
    output validity, and suppresses writes; stored words survive reset.
    ``read_first`` returns the old word on writes, ``write_first`` the new word,
    and ``no_change`` holds the previous output. Invalid addresses never write
    and produce zero on an enabled edge, regardless of collision mode.

    Initialization uses exact raw component integers (fixed point is a wire
    interpretation). This is generic memory RTL, not a target BRAM guarantee.
    """

    def __init__(self, *, width, words, signed_data=False, mode="read_first"):
        validate_ram_config(width=width, words=words, signed_data=signed_data, mode=mode)
        self.words = tuple(words)
        self.mode = mode
        self.shape = signed(width) if signed_data else unsigned(width)
        self.addr = Signal(max(1, (len(words) - 1).bit_length()))
        self.write_data = Signal(self.shape)
        self.write_enable = Signal()
        self.enable = Signal(init=1)
        self.reset = Signal()
        self.data = Signal(self.shape)
        self.memory = Memory(shape=self.shape, depth=len(words), init=self.words)
        self.write = self.memory.write_port(domain="sync")
        self.read = self.memory.read_port(
            domain="sync", transparent_for=(self.write,) if mode == "write_first" else ())
        self.valid = Signal(init=0)

    def ports(self):
        return [self.addr, self.write_data, self.write_enable,
                self.enable, self.reset, self.data]

    def elaborate(self, platform):
        m = Module()
        m.submodules.memory = self.memory
        in_range = self.addr < len(self.words)
        active = self.enable & ~self.reset
        writing = active & self.write_enable & in_range
        reading = active & (~writing if self.mode == "no_change" else 1)
        m.d.comb += [
            self.write.addr.eq(self.addr), self.write.data.eq(self.write_data),
            self.write.en.eq(writing), self.read.addr.eq(self.addr),
            self.read.en.eq(reading), self.data.eq(Mux(self.valid, self.read.data, 0)),
        ]
        with m.If(self.reset):
            m.d.sync += self.valid.eq(0)
        with m.Elif(reading):
            m.d.sync += self.valid.eq(in_range)
        return m


class SimpleDualPortRAM(SinglePortRAM):
    """One writer and independent reader on a shared clock, latency=1, II=1.

    Modes apply only when an enabled valid write collides with the read address.
    Other writes never stall reads. Reset suppresses writes and clears output,
    not memory. Enable holds both accesses. Invalid read/write addresses are
    handled independently (zero read / suppressed write).
    """

    def __init__(self, *, width, words, signed_data=False, mode="read_first"):
        super().__init__(width=width, words=words, signed_data=signed_data, mode=mode)
        self.write_addr = Signal.like(self.addr, name="write_addr")
        self.addr = self.write_addr  # Common generator writer interface.
        self.read_addr = Signal.like(self.addr, name="read_addr")

    def ports(self):
        return [self.write_addr, self.read_addr, self.write_data, self.write_enable,
                self.enable, self.reset, self.data]

    def elaborate(self, platform):
        m = Module()
        m.submodules.memory = self.memory
        active = self.enable & ~self.reset
        writing = active & self.write_enable & (self.write_addr < len(self.words))
        collision = writing & (self.write_addr == self.read_addr)
        reading = active & (~collision if self.mode == "no_change" else 1)
        m.d.comb += [
            self.write.addr.eq(self.write_addr), self.write.data.eq(self.write_data),
            self.write.en.eq(writing), self.read.addr.eq(self.read_addr),
            self.read.en.eq(reading), self.data.eq(Mux(self.valid, self.read.data, 0)),
        ]
        with m.If(self.reset):
            m.d.sync += self.valid.eq(0)
        with m.Elif(reading):
            m.d.sync += self.valid.eq(self.read_addr < len(self.words))
        return m


class DualPortRAM(SimpleDualPortRAM):
    """One writer, independent reader, and registered writer-address readback.

    Each output has its own read-during-write policy. Both share storage,
    clock, enable and output-only reset. This is not two writable ports.
    """

    def __init__(self, *, width, words, signed_data=False, mode="read_first", writer_mode="read_first"):
        validate_ram_config(width=width, words=words, signed_data=signed_data, mode=writer_mode)
        super().__init__(width=width, words=words, signed_data=signed_data, mode=mode)
        self.writer_mode = writer_mode
        self.writer_read = self.memory.read_port(domain="sync",
            transparent_for=(self.write,) if writer_mode == "write_first" else ())
        self.writer_valid = Signal(init=0)
        self.writer_data = Signal(self.shape)

    def ports(self):
        return [*super().ports(), self.writer_data]

    def elaborate(self, platform):
        m = super().elaborate(platform)
        in_range = self.write_addr < len(self.words)
        active = self.enable & ~self.reset
        writing = active & self.write_enable & in_range
        reading = active & (~writing if self.writer_mode == "no_change" else 1)
        m.d.comb += [self.writer_read.addr.eq(self.write_addr), self.writer_read.en.eq(reading),
                     self.writer_data.eq(Mux(self.writer_valid, self.writer_read.data, 0))]
        with m.If(self.reset):
            m.d.sync += self.writer_valid.eq(0)
        with m.Elif(reading):
            m.d.sync += self.writer_valid.eq(in_range)
        return m


class TrueDualPortRAM(Elaboratable):
    """Two read/write ports, one shared clock, one-edge reads, II=1.

    Each reader's mode applies to either writer targeting its address. A valid
    simultaneous same-address write is forbidden: the explicit Flow guard
    inhibits both writes and both reads, retains memory, and records collision.
    This defines guarded behavior, not raw FPGA memory collision semantics.
    Collision describes the last enabled edge; disable holds it, reset clears
    it and both outputs while retaining memory. Invalid writes never collide.
    """

    def __init__(self, *, width, words, signed_data=False, mode_a="read_first", mode_b="read_first"):
        for mode in (mode_a, mode_b):
            validate_ram_config(width=width, words=words, signed_data=signed_data, mode=mode)
        self.words = tuple(words)
        self.modes = (mode_a, mode_b)
        self.shape = signed(width) if signed_data else unsigned(width)
        address_width = max(1, (len(words)-1).bit_length())
        self.addr_a = Signal(address_width)
        self.addr_b = Signal(address_width)
        self.write_data_a = Signal(self.shape)
        self.write_data_b = Signal(self.shape)
        self.we_a = Signal()
        self.we_b = Signal()
        self.enable = Signal(init=1)
        self.reset = Signal()
        self.data_a = Signal(self.shape)
        self.data_b = Signal(self.shape)
        self.collision = Signal(init=0)
        self.memory = Memory(shape=self.shape, depth=len(words), init=self.words)
        self.writes = [self.memory.write_port(domain="sync") for _ in range(2)]
        self.reads = [self.memory.read_port(domain="sync",
            transparent_for=tuple(self.writes) if mode == "write_first" else ()) for mode in self.modes]
        self.valids = [Signal(name=f"valid_{index}", init=0) for index in range(2)]

    def ports(self):
        return [self.addr_a, self.write_data_a, self.we_a,
                self.addr_b, self.write_data_b, self.we_b,
                self.enable, self.reset, self.data_a, self.data_b, self.collision]

    def elaborate(self, platform):
        m = Module()
        m.submodules.memory = self.memory
        addresses = (self.addr_a, self.addr_b)
        values = (self.write_data_a, self.write_data_b)
        outputs = (self.data_a, self.data_b)
        valid_write = (self.we_a & (self.addr_a < len(self.words)),
                       self.we_b & (self.addr_b < len(self.words)))
        conflict = valid_write[0] & valid_write[1] & (self.addr_a == self.addr_b)
        active = self.enable & ~self.reset
        with m.If(self.reset):
            m.d.sync += self.collision.eq(0)
        with m.Elif(self.enable):
            m.d.sync += self.collision.eq(conflict)
        for index in range(2):
            write, read, valid = self.writes[index], self.reads[index], self.valids[index]
            hit = valid_write[index] | (valid_write[1-index] & (addresses[0] == addresses[1]))
            reading = active & ~conflict & (~hit if self.modes[index] == "no_change" else 1)
            m.d.comb += [write.addr.eq(addresses[index]), write.data.eq(values[index]),
                         write.en.eq(active & ~conflict & valid_write[index]),
                         read.addr.eq(addresses[index]), read.en.eq(reading),
                         outputs[index].eq(Mux(valid, read.data, 0))]
            with m.If(self.reset):
                m.d.sync += valid.eq(0)
            with m.Elif(reading):
                m.d.sync += valid.eq(addresses[index] < len(self.words))
        return m
