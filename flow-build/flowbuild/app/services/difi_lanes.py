"""Two lockstep difi_core instances share headers and split 16-bit I/Q payloads."""
from amaranth import Cat, Mux, Signal, ResetSignal
from app.services.axis_bus import network_word, queue


def transmit(m, bus, lane, other, ready, domain, samples, count, single_tail):
    """The seventh header word and the first I/Q pair share a beat."""
    fifo = queue(m, 73, target=domain)
    pos = Signal(range(8))
    held, pending, flush = Signal(32), Signal(), Signal()
    last = lane["tx_last"]
    take = lane["tx_valid"] & ready
    payload = samples & (pos == 7)
    two = payload & ~(last & single_tail)
    size = Signal(16)
    m.d.comb += size.eq((count << 1) + 7 - single_tail)
    word = lane["tx_word"]
    first = network_word(Mux(samples & (pos == 0), Cat(size, word[16:]), word))
    second = network_word(other["tx_word"])
    # A full final pair leaves one high word to flush on the next cycle.
    # Register the assembled beat to keep the FIFO write enable local.
    valid, beat = Signal(), Signal(73)
    space = ~valid | fifo.w_rdy
    with m.If(space):
        m.d.sync += [
            valid.eq(flush | (take & (pending | last))),
            beat.eq(Cat(Mux(pending, held, first), first,
                        Mux(pending & ~flush, 0xff, 0x0f), flush | (last & ~two))),
        ]
    m.d.comb += [
        ready.eq(space & ~flush),
        fifo.w_en.eq(valid & fifo.w_rdy), fifo.w_data.eq(beat),
        Cat(bus.data, bus.keep, bus.last).eq(fifo.r_data),
        bus.valid.eq(fifo.r_rdy), fifo.r_en.eq(bus.ready & fifo.r_rdy),
    ]
    with m.If(flush & space):
        m.d.sync += [flush.eq(0), pending.eq(0)]
    with m.If(take):
        with m.If(last):
            m.d.sync += pos.eq(0)
        with m.Elif(pos < 7):
            m.d.sync += pos.eq(pos + 1)
        m.d.sync += [held.eq(Mux(two, second, first)), pending.eq(two | (~pending & ~last)),
                     flush.eq(two & last)]


def receive(m, bus, iq, inputs, lane, domain):
    """Broadcast headers, then take the buffered high word and next low word together."""
    fifo = queue(m, 73, source=domain)
    m.d.comb += [bus.ready.eq(fifo.w_rdy & ~ResetSignal(domain)),
                 fifo.w_en.eq(bus.valid & bus.ready), fifo.w_data.eq(Cat(bus.data, bus.keep, bus.last))]
    low = network_word(fifo.r_data[:32])
    high = network_word(fifo.r_data[32:64])
    keep, end = fifo.r_data[64:72], fifo.r_data[72]
    half = end & (keep == 15)
    buffered, held, held_last = Signal(), Signal(32), Signal()
    pos, paired, odd, draining = Signal(range(8)), Signal(), Signal(), Signal()
    dual = paired & (pos == 7)
    need = ~buffered | (dual & ~held_last)
    available = ~draining & (~need | fifo.r_rdy)
    # Register both lanes before the parser. A stalled parser holds the
    # complete transfer and prevents the gearbox consuming another word.
    valid, final = Signal(), Signal()
    a, b = Signal(32), Signal(32)
    enable = ~valid | lane["rx_ready"]
    take = available & enable
    pop = take & need
    m.d.comb += fifo.r_en.eq(pop)
    last = Mux(need, half, held_last)
    bad_mask = pop & (keep != 255) & ~half
    # Narrow formats and metadata use the unmodified serial decoder.
    start = (low[24:] == 0x18) & (low[:16] >= 8) & (lane["rx_bit_depth"] == 16)
    words = Signal(16)
    m.d.comb += words.eq((low[1:16] + 4))
    primary = Signal(32)
    m.d.comb += primary.eq(Mux(buffered, held, low))
    with m.If((pos == 0) & start):
        m.d.comb += primary.eq(Cat(words, low[16:]))
    # A whole 16+16 bit pair never needs padding. Force a parser fault on
    # malformed padding before it could alter the lane retirement schedule.
    with m.If(paired & (pos == 2) & (low[27:] != 0)):
        m.d.comb += primary.eq(0)
    inputs.update(rx_valid=valid, rx_word=a, rx_last=final)
    other = Mux(dual & ~held_last, low, primary)
    with m.If(enable):
        m.d.sync += valid.eq(available)
    with m.If(take):
        m.d.sync += [a.eq(primary), b.eq(other), final.eq(last)]
    mismatch = Signal()
    with m.If(take):
        m.d.sync += buffered.eq(need & ~half)
        with m.If(need):
            m.d.sync += [held.eq(high), held_last.eq(end)]
        with m.If(pos == 0):
            m.d.sync += [paired.eq(start), odd.eq(~low[0])]
        with m.If(last):
            m.d.sync += [pos.eq(0), draining.eq(1),
                         mismatch.eq(dual & (odd != held_last))]
        with m.Elif(pos < 7):
            m.d.sync += pos.eq(pos + 1)
    # Keep the tail mask and metadata stable until the consumer accepts the frame.
    with m.If(lane["rx_packet_ok"] | lane["rx_packet_error"]):
        m.d.sync += [draining.eq(0), mismatch.eq(0), paired.eq(0)]
    m.d.comb += iq.keep.eq(Mux(paired & ~(odd & lane["rx_iq_last"]), 255, 15))
    return b, bad_mask, mismatch
