"""AXI stream adapters for a graph with a 32-bit network-order word interface."""
from amaranth import Cat, Const, Mux, Signal, ResetSignal
from amaranth.lib.fifo import AsyncFIFOBuffered, SyncFIFOBuffered


class Ports:
    def __init__(self):
        self.signals = {}

    def pin(self, name, width=1):
        if name in self.signals:
            raise ValueError(f"Duplicate pin {name}")
        self.signals[name] = Signal(width, name=name)
        return self.signals[name]

    def stream(self, name, width, *, keep=False, user=0):
        return Stream(self, name, width, keep, user)


class Stream:
    def __init__(self, ports, name, width, keep, user):
        self.data = ports.pin(name + "_tdata", width)
        self.last = ports.pin(name + "_tlast")
        self.valid = ports.pin(name + "_tvalid")
        self.ready = ports.pin(name + "_tready")
        if keep:
            self.keep = ports.pin(name + "_tkeep", width // 8)
        if user:
            self.user = ports.pin(name + "_tuser", user)


def queue(m, width, source="sync", target="sync"):
    if source == target:
        fifo = SyncFIFOBuffered(width=width, depth=16)
    else:
        fifo = AsyncFIFOBuffered(width=width, depth=17, w_domain=source, r_domain=target)
    m.submodules += fifo
    return fifo


def network_word(data):
    # The first transmitted byte occupies lane zero on AXIS.
    return Cat(*(data.word_select(i, 8) for i in reversed(range(4))))


def packet_output(m, bus, data, valid, last, ready, domain):
    """Gather consecutive words into low lanes. Include final partial beats."""
    width = len(bus.data)
    lanes = width // 32
    fifo = queue(m, width + lanes*4 + 1, target=domain)
    index = Signal(range(max(2, lanes)))
    staged = Signal(width)
    lane = network_word(data)
    merged = Cat(*(Mux(index == k, lane, staged.word_select(k, 32)) for k in range(lanes)))
    mask = Cat(*(Mux(index >= k, 15, 0) for k in range(lanes)))
    flush = last | (index == lanes-1)
    m.d.comb += [
        ready.eq(fifo.w_rdy), fifo.w_en.eq(valid & flush & fifo.w_rdy),
        fifo.w_data.eq(Cat(merged, mask, last)),
        Cat(bus.data, bus.keep, bus.last).eq(fifo.r_data),
        bus.valid.eq(fifo.r_rdy), fifo.r_en.eq(bus.ready & fifo.r_rdy),
    ]
    with m.If(valid & ready):
        m.d.sync += [staged.eq(merged), index.eq(Mux(flush, 0, index+1))]


def packet_input(m, bus, data, valid, last, ready, domain):
    """Serialize contiguous whole words. Flag unsupported byte masks."""
    width = len(bus.data)
    lanes = width // 32
    fifo = queue(m, width + lanes*4 + 1, source=domain)
    index = Signal(range(max(2, lanes)))
    payload, mask, end = fifo.r_data[:width], fifo.r_data[width:-1], fifo.r_data[-1]
    legal = Const(0)
    final_index = Const(lanes-1)
    for k in range(lanes):
        matched = mask == (1 << (4*(k+1)))-1
        legal = legal | (matched & (end | (k == lanes-1)))
        final_index = Mux(matched, k, final_index)
    finish = index == final_index
    m.d.comb += [
        bus.ready.eq(fifo.w_rdy & ~ResetSignal(domain)), fifo.w_en.eq(bus.valid & bus.ready),
        fifo.w_data.eq(Cat(bus.data, bus.keep, bus.last)),
        data.eq(network_word(payload.word_select(index, 32))),
        valid.eq(fifo.r_rdy), last.eq(end & finish),
        fifo.r_en.eq(valid & ready & finish),
    ]
    with m.If(valid & ready):
        m.d.sync += index.eq(Mux(finish, 0, index+1))
    return valid & ready & ~legal & (index == 0)


def axil(m, ports, registers, read_only, idle):
    """32-bit slave. Accept independent AW/W arrivals and one outstanding read."""
    def pin(name, width=1):
        return ports.pin("s_axi_" + name, width)

    awaddr, awvalid, awready = pin("awaddr", 8), pin("awvalid"), pin("awready")
    wdata, wstrb = pin("wdata", 32), pin("wstrb", 4)
    wvalid, wready = pin("wvalid"), pin("wready")
    bvalid, bready, bresp = pin("bvalid"), pin("bready"), pin("bresp", 2)
    araddr, arvalid, arready = pin("araddr", 8), pin("arvalid"), pin("arready")
    rvalid, rready, rresp, rdata = pin("rvalid"), pin("rready"), pin("rresp", 2), pin("rdata", 32)
    have_addr, have_data = Signal(), Signal()
    addr, data, strobe = Signal(8), Signal(32), Signal(4)
    m.d.comb += [awready.eq(~have_addr & ~bvalid), wready.eq(~have_data & ~bvalid), arready.eq(~rvalid)]
    with m.If(awvalid & awready):
        m.d.sync += [addr.eq(awaddr), have_addr.eq(1)]
    with m.If(wvalid & wready):
        m.d.sync += [data.eq(wdata), strobe.eq(wstrb), have_data.eq(1)]
    with m.If(bvalid & bready):
        m.d.sync += bvalid.eq(0)
    with m.If(have_addr & have_data):
        m.d.sync += [have_addr.eq(0), have_data.eq(0), bvalid.eq(1), bresp.eq(2)]
        with m.If(idle):
            with m.Switch(addr):
                for offset, reg in registers.items():
                    with m.Case(offset):
                        m.d.sync += bresp.eq(0)
                        for byte in range(4):
                            with m.If(strobe[byte]):
                                m.d.sync += reg.word_select(byte, 8).eq(data.word_select(byte, 8))
    with m.If(rvalid & rready):
        m.d.sync += rvalid.eq(0)
    with m.If(arvalid & arready):
        m.d.sync += [rvalid.eq(1), rdata.eq(0), rresp.eq(2)]
        with m.Switch(araddr):
            for offset, value in {**registers, **read_only}.items():
                with m.Case(offset):
                    m.d.sync += [rdata.eq(value), rresp.eq(0)]
    return have_addr & have_data & idle
