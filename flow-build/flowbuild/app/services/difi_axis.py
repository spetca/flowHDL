"""Generate optional bus shells around Flow's exported difi_core."""
import io
import re
from zipfile import ZipFile, ZIP_DEFLATED

from amaranth import (Array, Cat, ClockDomain, ClockSignal, Const, Instance,
                      Module, Mux, ResetSignal, Signal)
from amaranth.back.verilog import convert
from amaranth.lib.cdc import FFSynchronizer, ResetSynchronizer
from amaranth.lib.memory import Memory
from app.services.axis_bus import Ports, axil, packet_input, packet_output

PROFILES = ("difi_tx_axis", "difi_rx_axis", "difi_duplex_axis", "difi_subsystem")
INPUTS = dict(tx_start=1, tx_packet_class=4, tx_information_class=9, tx_tsi=2,
              tx_tsf=2, tx_packet_words=16, tx_padding=5, tx_stream_id=32,
              tx_seconds=32, tx_fraction=64, tx_body_word=32, tx_body_valid=1,
              tx_pairs=15, tx_bits=5, tx_i=16, tx_q=16, tx_iq_valid=1, tx_ready=1,
              rx_word=32, rx_valid=1, rx_last=1, rx_stream_id=32, iq_ready=1,
              meta_ready=1, loopback=1)
OUTPUTS = dict(tx_busy=1, tx_invalid=1, tx_iq_ready=1, tx_body_ready=1,
               tx_word=32, tx_valid=1, tx_last=1, rx_ready=1, rx_i_sample=16,
               rx_q_sample=16, rx_iq_valid=1, rx_iq_last=1, rx_packet_ok=1,
               rx_packet_error=1, rx_sequence_gap=1, rx_context_valid=1,
               rx_bit_depth=5, rx_packet_class=16, rx_information_class=16,
               rx_seconds=32, rx_fraction=64, rx_body_valid=1, rx_body_word=32,
               rx_body_last=1)


def counter(m, event, domain="sync"):
    count = Signal(32)
    with m.If(event):
        m.d[domain] += count.eq(count + 1)
    if domain == "sync":
        return count
    # Register Gray code before crossing. Only the synchronized count is read.
    gray, synced, decoded = Signal(32), Signal(32), Signal(32)
    m.d[domain] += gray.eq(count ^ (count >> 1))
    m.submodules += FFSynchronizer(gray, synced)
    binary = synced
    for shift in (1, 2, 4, 8, 16):
        binary = binary ^ (binary >> shift)
    m.d.sync += decoded.eq(binary)
    return decoded


def transmitter(m, p, inputs, out, width, domain, config):
    sid, rate, bw, rf, interval = config
    iq = p.stream("s_axis_iq", 32, user=192)
    packet = p.stream("m_axis_packet", width, keep=True)
    ready = Signal()
    packet_output(m, packet, out["tx_word"], out["tx_valid"], out["tx_last"], ready, domain)
    memory = m.submodules.samples = Memory(shape=32, depth=1024, init=[])
    wr, rd = memory.write_port(), memory.read_port(domain="comb")
    count, index, pos = Signal(11), Signal(11), Signal(5)
    user, remaining, previous = Signal(192), Signal(32), Signal(32)
    fill, drop, header, context, start, data = range(6)
    state = Signal(range(6))
    idle = (state == fill) & (count == 0) & ~iq.valid
    accept = iq.valid & iq.ready
    overflow = accept & (state == fill) & (count == 1023) & ~iq.last
    error = p.pin("tx_error")
    m.d.comb += [
        iq.ready.eq(((state == fill) | (state == drop)) & ~ResetSignal()),
        wr.en.eq(accept & (state == fill)), wr.addr.eq(count[:10]), wr.data.eq(iq.data),
        rd.addr.eq(index[:10]), error.eq(overflow | out["tx_invalid"]),
    ]
    stream = sid if sid is not None else user[:32]
    first = Signal(init=1)
    changed = first | (previous != stream)
    body = Array([Cat(Const(0x7bb98000, 31), changed), 75, bw >> 12, bw << 20,
                  0, 0, rf >> 12, rf << 20, 0, 0, 0, 0, rate >> 12, rate << 20,
                  0, 0, 0, 0, 0xa00003cf, 0])
    is_context = (state == header) | (state == context)
    inputs.update(tx_start=(state == header) | (state == start), tx_packet_class=is_context,
                  tx_tsi=1, tx_tsf=2, tx_packet_words=Mux(is_context, 27, count+7),
                  tx_pairs=Mux(is_context, 0, count), tx_bits=16, tx_stream_id=stream,
                  tx_seconds=user[96:128], tx_fraction=user[128:], tx_ready=ready,
                  tx_body_valid=(state == context) & (pos < 20), tx_body_word=body[pos],
                  tx_i=rd.data[16:], tx_q=rd.data[:16], tx_iq_valid=(state == data) & (index < count))
    with m.If(accept):
        with m.If(state == drop):
            with m.If(iq.last):
                m.d.sync += state.eq(fill)
        with m.Elif(overflow):
            m.d.sync += [state.eq(drop), count.eq(0)]
        with m.Else():
            with m.If(count == 0):
                m.d.sync += user.eq(iq.user)
            m.d.sync += count.eq(count+1)
            with m.If(iq.last):
                current = sid if sid is not None else Mux(count == 0, iq.user[:32], user[:32])
                due = first | (current != previous) | (remaining == 0)
                m.d.sync += state.eq(Mux((interval != 0) & due, header, start))
                with m.If(~due):
                    m.d.sync += remaining.eq(remaining-1)
    with m.If(state == header):
        m.d.sync += state.eq(context)
    with m.If(state == context):
        with m.If(out["tx_body_ready"] & (pos < 20)):
            m.d.sync += pos.eq(pos+1)
        with m.If(~out["tx_busy"]):
            m.d.sync += [state.eq(start), pos.eq(0), first.eq(0), previous.eq(stream),
                         remaining.eq(Mux(interval > 0, interval-1, 0))]
    with m.If(state == start):
        m.d.sync += state.eq(data)
    with m.If(state == data):
        with m.If(out["tx_iq_ready"] & (index < count)):
            m.d.sync += index.eq(index+1)
        with m.If(~out["tx_busy"]):
            m.d.sync += [state.eq(fill), count.eq(0), index.eq(0)]
    with m.If(out["tx_invalid"]):
        m.d.sync += [state.eq(fill), count.eq(0), index.eq(0), pos.eq(0), first.eq(1)]
    return idle, first, counter(m, error)


def receiver(m, p, inputs, out, width, domain, sid):
    packet = p.stream("s_axis_packet", width, keep=True)
    iq = p.stream("m_axis_iq", 32, user=192)
    meta = p.stream("m_axis_meta", 32, user=192)
    word, valid, last = Signal(32), Signal(), Signal()
    bad = packet_input(m, packet, word, valid, last, out["rx_ready"], domain)
    inputs.update(rx_word=word, rx_valid=valid, rx_last=last, rx_stream_id=sid,
                  iq_ready=iq.ready, meta_ready=meta.ready)
    user = Cat(sid, out["rx_packet_class"], out["rx_information_class"],
               Const(0x6a621e, 32), out["rx_seconds"], out["rx_fraction"])
    m.d.comb += [iq.data.eq(Cat(out["rx_q_sample"], out["rx_i_sample"])),
                 iq.valid.eq(out["rx_iq_valid"]), iq.last.eq(out["rx_iq_last"]),
                 meta.valid.eq(out["rx_body_valid"]), meta.last.eq(out["rx_body_last"]),
                 meta.data.eq(out["rx_body_word"]), meta.user.eq(user), iq.user.eq(user)]
    payload = Cat(packet.data, packet.keep, packet.last)
    held, stalled = Signal(len(payload)), Signal()
    m.d[domain] += [held.eq(payload), stalled.eq(packet.valid & ~packet.ready)]
    loss = stalled & (~packet.valid | (held != payload))
    errors = {}
    for offset, name, event in [(32, "rx_packet_ok", out["rx_packet_ok"]),
                                (36, "rx_packet_error", out["rx_packet_error"]),
                                (40, "rx_sequence_gap", out["rx_sequence_gap"]),
                                (44, "rx_overflow", loss), (48, "rx_keep_error", bad)]:
        pin = p.pin(name)
        m.d.comb += pin.eq(event)
        errors[offset] = counter(m, pin, domain if offset == 44 else "sync")
    return errors


def wrapper(profile, width, cdc):
    if profile not in PROFILES or type(width) is not int or width not in (32, 64, 128) or type(cdc) is not bool:
        raise ValueError("Choose a DIFI profile, 32/64/128 packet bits and a Boolean CDC setting")
    m, p = Module(), Ports()
    reset = p.pin("aresetn")
    domain = "packet" if cdc else "sync"
    for name in (["sync", "packet"] if cdc else ["sync"]):
        m.domains += ClockDomain(name)
        m.d.comb += ClockSignal(name).eq(p.pin("aclk" if name == "sync" else "packet_aclk"))
        m.submodules += ResetSynchronizer(~reset, domain=name)
    inputs = dict.fromkeys(INPUTS, 0)
    out = {key: Signal(bits, name="core_"+key) for key, bits in OUTPUTS.items()}
    controlled = profile == "difi_subsystem"
    config = [Signal(32, init=n) for n in (0, 1000000, 800000, 1950000000, 128)]
    if not controlled:
        config[0] = None
    if profile != "difi_rx_axis":
        idle, first, tx_errors = transmitter(m, p, inputs, out, width, domain, config)
    if profile != "difi_tx_axis":
        stats = receiver(m, p, inputs, out, width, domain,
                         config[0] if controlled else p.pin("rx_stream_id", 32))
    if controlled:
        stats[52] = tx_errors
        written = axil(m, p, {4*i: reg for i, reg in enumerate(config)}, stats, idle)
        with m.If(written):
            m.d.sync += first.eq(1)
    pins = {}
    for name, bits in INPUTS.items():
        pin = Signal(bits, name="in_"+name)
        m.d.comb += pin.eq(inputs[name])
        pins["i_"+name] = pin
    pins.update({"o_"+k: v for k, v in out.items()})
    m.submodules.design = Instance("difi_core", i_clk=ClockSignal(), i_rst=ResetSignal(), **pins)
    return convert(m, name=profile, ports=list(p.signals.values()), emit_src=False)


TCL = """# Run from the extracted archive with the FPGA part as the first argument.
if {$argc != 1} {error "Supply a Vivado part name"}
set top @TOP@
create_project $top ./project -part [lindex $argv 0]
add_files [glob ./rtl/*.v]
set_property top $top [current_fileset]
update_compile_order -fileset sources_1
ipx::package_project -root_dir ./ip -vendor flowhdl.org -library user -taxonomy /UserIP -import_files
set core [ipx::current_core]
foreach bus [ipx::get_bus_interfaces -of_objects $core] {
    set name [get_property NAME $bus]
    if {[regexp -nocase {^[ms]_axi(s_.*)?$} $name]} {
        set clk aclk
        if {@CDC@ && [string match -nocase *_packet $name]} {set clk packet_aclk}
        ipx::associate_bus_interfaces -busif $name -clock $clk $core
    }
}
ipx::check_integrity $core
ipx::save_core $core
"""

DRIVER = '''"""Use blocking MMIO callbacks with byte offsets. Propagate AXI errors."""


class DifiSubsystem:
    def __init__(self, read32, write32):
        self.read = read32
        self.write = write32

    def configure(self, stream_id, rate=1000000, bandwidth=800000, rf=1950000000, interval=128):
        """Call with both streams stopped. Interval zero disables context."""
        values = (stream_id, rate, bandwidth, rf, interval)
        if not 0 < bandwidth <= rate or any(type(n) is not int or not 0 <= n < 2**32 for n in values):
            raise ValueError("Expected unsigned 32-bit settings and 0 < bandwidth <= rate")
        for index, value in enumerate(values):
            self.write(index * 4, value)
            if self.read(index * 4) != value:
                raise IOError("DIFI register readback failed")

    def counters(self):
        names = ("packets", "errors", "sequence_gaps", "overflows", "bad_masks", "tx_errors")
        return {key: self.read(32 + i * 4) for i, key in enumerate(names)}
'''

GUIDE = """Run vivado -mode batch -source package.tcl -tclargs PART from this folder.
Use aclk for samples, metadata, status and AXI4-Lite. Assert aresetn low
across both clocks. Release is synchronized separately in each domain.
Packet ports use @CLOCK@. Constrain clocks and CDC paths for your board.

Packets carry DIFI words without Ethernet, IP or UDP headers. Byte zero
is TDATA[7:0]. Assert TLAST at packet end and TKEEP for contiguous low
bytes in multiples of four. Honor TREADY on every interface. Unsupported
masks or a changed/withdrawn stalled beat invalidate the stream even if
the parser reports packet_ok. Reset after transport errors. rx_overflow
is a packet-clock pulse for a changed or withdrawn stalled beat.
rx_keep_error pulses once per invalid beat in the sample clock domain.

I/Q TDATA is signed I[31:16] and Q[15:0]. TLAST ends the sample frame.
TUSER[31:0] is the stream ID, [95:32] the class ID, [127:96] seconds
and [191:128] the fraction. TX reads the first beat's time (UTC and
picoseconds) and ID, ignoring class. TX sends Basic 16-bit data only.
It buffers 1 to 1024 pairs, drains oversize frames with tx_error and
stalls while transmitting. Context precedes the first frame and every
128 frames thereafter, or on ID change. This is a packet interval,
not a wall-clock timer. Default sample rate 1 MHz, bandwidth 800 kHz,
RF 1.95 GHz. RX expects a stable matching stream ID. Consume metadata
as numeric 32-bit body words on m_axis_meta or tie its TREADY high.
RX samples are provisional until rx_packet_ok. Discard on rx_packet_error.
Narrow samples can stall packet input while several pairs drain.
"""

REGISTERS = """
Subsystem AXI4-Lite, 32-bit values at byte offsets, reset ID zero.
Stop both streams and drain queues before writes. Configuration applies
to both directions and overrides the TX TUSER stream ID. Busy TX writes
or unknown addresses return SLVERR. A write schedules fresh context.
0 stream ID, 4 sample rate Hz, 8 bandwidth Hz, 12 RF Hz,
16 data packets per context (0 disables).
Read-only wrapping counters cleared by reset
32 good RX packets including context, 36 RX parser errors, 40 gaps,
44 stalled-beat violations, 48 invalid masks, 52 TX errors.
"""


def bundle(module, files, options):
    from app.services.experiments import describe_channels
    if module["name"] != "difi_core" or not isinstance(options, dict):
        raise ValueError("AXI profiles require difi_core")
    channels = describe_channels(module)
    for role, expected in (("input", INPUTS), ("output", OUTPUTS)):
        actual = {c["name"]: c["width"] for c in channels if c["role"] == role
                  and not c["complex"] and c["lanes"] == 1}
        if actual != expected or len(expected) != sum(c["role"] == role for c in channels):
            raise ValueError(f"Restore the difi_core {role} ports and widths before exporting")
    profile, width, cdc = options.get("profile"), options.get("width"), options.get("cdc", False)
    if not any(f["filename"] == "difi_core.v" for f in files):
        raise ValueError("Verilog generation failed. Check Yosys installation.")
    source = wrapper(profile, width, cdc)
    buf = io.BytesIO()
    with ZipFile(buf, "w", compression=ZIP_DEFLATED) as archive:
        archive.writestr(f"rtl/{profile}.v", source)
        for item in files:
            name = item["filename"]
            if name.endswith(".v"):
                if not re.fullmatch(r"[a-zA-Z0-9_]+\.v", name) or "rtl/"+name in archive.namelist():
                    raise ValueError("Unsafe or duplicate Verilog filename")
                archive.writestr("rtl/"+name, re.sub(r"\(\* top =\s*1\s*\*\)", "", item["content"]))
        archive.writestr("package.tcl", TCL.replace("@TOP@", profile).replace("@CDC@", str(int(cdc))))
        guide = GUIDE.replace("@CLOCK@", "packet_aclk" if cdc else "aclk")
        if profile == "difi_subsystem":
            archive.writestr("driver.py", DRIVER)
            guide += REGISTERS
        archive.writestr("README.txt", f"{profile}, {width}-bit packet interface\n\n"+guide)
    buf.seek(0)
    return buf
