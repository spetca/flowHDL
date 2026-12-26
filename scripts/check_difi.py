"""Check actual ready/valid transfers from generated RTL against DIFI-Certification."""
import argparse
import json
import sys
import tempfile
from pathlib import Path

from check_examples import ROOT, execute_worker, normalize_and_validate_ir
from flow_runtime.cosim import cosimulate, describe_channels


def replay(module, test, simulator, work):
    result, status = execute_worker({"module": module, "script": test["script"], "legacy": False}, timeout=120)
    if status != 200 or not result.get("pass"):
        raise AssertionError(result.get("error") or status)
    capture, = result["captures"]
    ports = [c for c in describe_channels(module) if c["role"] != "internal"]
    inputs, expected = {}, {}
    for channel in ports:
        for pin in channel["physical"]:
            name = pin["name"]
            dest = inputs if channel["role"] == "input" else expected
            dest[name] = list(map(int, capture["signals"][name]))
    clocks = capture["clocks"]
    reset = capture["request"].get("controls", {}).get("reset", [])
    reset = reset + [False]*(clocks-len(reset))
    rtl = cosimulate(module, inputs, ports, reset, work, simulator, capture_before=True)
    if rtl != expected:
        raise AssertionError(f"{test['name']}: RTL and Flow captures differ")
    # A ready/valid transfer uses the values just before the active edge.
    bus = json.loads((work / "cosim/before.json").read_text())
    return bus, inputs, reset, clocks


def transmit(module, test, simulator, work):
    bus, inputs, reset, clocks = replay(module, test, simulator, work)
    packets, samples = [], []
    buf = bytearray()
    for t in range(clocks):
        if reset[t]:
            buf.clear()
            continue
        if bus["iq_ready"][t] and inputs["iq_valid"][t]:
            samples.append(complex(inputs["i_sample"][t], inputs["q_sample"][t]))
        if bus["word_valid"][t] and inputs["word_ready"][t]:
            buf.extend(bus["word"][t].to_bytes(4, "big"))
            if bus["word_last"][t]:
                packets.append(bytes(buf))
                buf.clear()
    assert packets and not buf
    return packets, samples


def check(oracle, name, packets, samples, work):
    defs = oracle.get_definitions("1.2.1")
    stats = oracle.PacketStats()
    log = work / "errors.log"
    # The backpressure bench isolates the data packet. Supply its known sample width.
    if name == "backpressure":
        stats.bit_depth = 16
    decoded = []
    for i, packet in enumerate(packets):
        kind = {1: "data", 4: "context"}[packet[0] >> 4]
        codec = defs[kind]
        parsed = codec.parse(packet)
        errors = codec.validate(parsed)
        assert not errors, (name, i, errors)
        assert parsed.header.pktSize * 4 == len(packet)
        assert parsed.fracSecsTimestamp < 10**12
        assert codec.build(parsed) == packet
        # Negative control: flipping a bit of the organization identifier must fail.
        damaged = bytearray(packet)
        damaged[11] ^= 1
        assert codec.validate(codec.parse(bytes(damaged)))
        iq = oracle.process_packet(packet, i, stats, str(log), defs,
                                   validate_rf_freq=1950000000, validate_if_freq=0,
                                   validate_bandwidth=800000)
        if kind == "context":
            assert stats.sample_rate == 1000000 and stats.bit_depth == 16
        else:
            decoded.extend((iq * 32768).tolist())
    assert not log.exists(), log.read_text()
    assert stats.compliant_context_count + stats.compliant_data_count == len(packets)
    assert decoded == samples
    print(f"{name}: {len(packets)} packets, {len(decoded)} I/Q pairs passed", flush=True)


def programmable_tx(oracle, directory, reference, samples, simulator):
    """Replay the fixed transmitter's samples through the duplex packer under stalls."""
    from app.services.difi_axis import INPUTS

    module, _ = normalize_and_validate_ir(json.loads((directory / "difi_core.json").read_text()))
    header = reference[1][:28]
    n = 32 + 3*len(samples)
    inputs = {name: [0]*n for name in INPUTS}
    settings = dict(tx_stream_id=int.from_bytes(header[4:8], "big"), tx_tsi=1, tx_tsf=2,
                    tx_seconds=int.from_bytes(header[16:20], "big"),
                    tx_fraction=int.from_bytes(header[20:28], "big"),
                    tx_pairs=len(samples), tx_bits=16, meta_ready=1, iq_ready=1)
    for name, value in settings.items():
        inputs[name] = [value]*n
    inputs["tx_start"][0] = 1
    inputs["tx_ready"] = [int(t % 7 not in (2, 3)) for t in range(n)]
    for j, sample in enumerate(samples):
        t = 12 + 3*j
        inputs["tx_iq_valid"][t] = 1
        inputs["tx_i"][t] = int(sample.real)
        inputs["tx_q"][t] = int(sample.imag)
    test = dict(name="programmable_tx", script="# flow:script-v1\nrun = sim.simulate(" +
                repr(inputs) + ', units="raw", capture="ports", vcd=False)\n')
    with tempfile.TemporaryDirectory() as tmp:
        bus, _, _, _ = replay(module, test, simulator, Path(tmp))
        assert not any(bus["tx_invalid"])
        data = bytearray()
        for t in range(n):
            if inputs["tx_iq_valid"][t]:
                assert bus["tx_iq_ready"][t], t
            if not bus["tx_valid"][t]:
                continue
            if not inputs["tx_ready"][t]:
                assert t+1 < n
                for pin in ("tx_word", "tx_last", "tx_valid"):
                    assert bus[pin][t] == bus[pin][t+1], (pin, t)
                continue
            data.extend(bus["tx_word"][t].to_bytes(4, "big"))
            assert bus["tx_last"][t] == (len(data) == len(reference[1])), t
        assert bytes(data) == reference[1]
        check(oracle, "programmable_tx", [reference[0], bytes(data)], samples, Path(tmp))


def receive(module, packets, samples, simulator, work, name):
    import struct
    words, ends, valid = [], [], []
    for packet in packets:
        for j, (word,) in enumerate(struct.iter_unpack(">I", packet)):
            words.extend([word, 0, 0])
            ends.extend([int(4*(j+1) == len(packet)), 0, 0])
            valid.extend([1, 0, 0])
    n = len(words) + 8
    sid = int.from_bytes(packets[0][4:8], "big")
    inputs = dict(word=words+[0]*8, word_valid=valid+[0]*8, word_last=ends+[0]*8,
                  stream_id=[sid]*n, iq_ready=[1]*n, meta_ready=[1]*n)
    # Keep every clock of the port trace without capturing every internal net.
    test = {"name": name, "script": '# flow:script-v1\nrun = sim.simulate(' +
            repr(inputs) + ', units="raw", capture="ports", vcd=False)\n'}
    bus, _, _, _ = replay(module, test, simulator, work)
    assert all(bus["word_ready"][i] for i, v in enumerate(valid) if v)
    assert sum(bus["packet_ok"]) == len(packets) and not any(bus["packet_error"])
    assert not any(bus["sequence_gap"])
    actual = [complex(i, q) for i, q, v in zip(bus["i_sample"], bus["q_sample"], bus["iq_valid"]) if v]
    assert actual == samples, (name, len(actual), len(samples))
    print(f"{name}: received {len(actual)} I/Q pairs", flush=True)
    return bus


def external_packets(oracle, checkout, module, simulator):
    from scapy.all import PcapReader, UDP
    files = sorted((checkout / "example_pcaps").glob("*.pcapng"))
    assert files, "No reference captures found"
    for path in files:
        with PcapReader(str(path)) as reader:
            context = payload = None
            for frame in reader:
                if UDP not in frame:
                    continue
                data = bytes(frame[UDP].payload)
                if data[:1] == b'\x49':
                    context = data
                elif data[:1] == b'\x18':
                    payload = data
                # The captures put context at the end. Replay it first for format discovery.
                if context and payload and context[4:8] == payload[4:8]:
                    data = payload
                    break
            else:
                raise AssertionError(f"No context and data pair in {path.name}")
        with tempfile.TemporaryDirectory() as tmp:
            work = Path(tmp)
            defs = oracle.get_definitions("1.2.1")
            stats = oracle.PacketStats()
            log = str(work / "errors.log")
            oracle.process_packet(context, 0, stats, log, defs)
            iq = oracle.process_packet(data, 1, stats, log, defs)
            samples = (iq * (1 << (stats.bit_depth-1))).tolist()
            receive(module, [context, data], samples, simulator, work, path.name)


def control_packets(oracle, directory, receiver, simulator):
    import difi_control as host
    import struct

    ids = (2, 42, 9)
    caps = host.capabilities(256, 1000000, 800000, 1950000000, 8192, (5, 0), (2, 0))
    frames = [host.context(0, 12, 1000000, 800000, 1950000000),
              host.context(2, 8, 1000000, 800000, 1950000000), host.version(2026, 1)]
    for ic in (2, 3, 5, 6):
        frames.append(host.timing(ic, ids, 1000000, -50, 8192, 2000))
    for short in (False, True):
        req = host.query(256, ids, short)
        assert host.respond(req, 43, (12, 3), (12, 4), caps) is None
        reply = host.respond(req, 42, (12, 3), (12, 4), caps)
        assert host.match_reply(req, reply) == ((12, 0, 3, 12, 0, 4) if short else caps)
        frames.extend([req, reply])
    status = host.Status(256, ids, 10**8)
    frames.append(status.poll(0, 0, 0))
    assert status.poll(1, 0, 0) is None
    frames.append(status.poll(10**8, 0, 0))
    frames.append(status.poll(10**8+1, 0, 1 << 29, (0, 0)))
    frames.append(status.poll(10**8+2, 0, 1 << 25, (0,)*6))

    link = host.SinkLink(status, 5000000000, 2000000000)
    assert not link.data(0)
    assert link.answer(0, host.query(256, ids), (12, 0), (12, 1), caps)
    assert link.data(10)
    link.context(20, 1 << 8)
    assert not link.data(21) and link.poll(21)[0].body[6] == 1 << 8
    link.context(30, 0)
    assert link.data(31)
    assert len(link.poll(5000000031)) == 2 and link.state == "idle"

    # The first body word can queue during the header. Leave ten idle cycles
    # after start so the single-entry queue drains before each following write.
    writes = []
    for frame in frames:
        def enqueue(addr, value):
            writes.append((addr, value))
            if addr == 28:
                writes.extend([None]*3)

        frame.submit(enqueue, lambda addr: 0, 7, (12, 3))
        writes.extend([None]*2)
    n = 4*len(writes)
    pulse = [int(row is not None and t == 0) for row in writes for t in range(4)]
    inputs = dict(awaddr=[row[0] if row else 0 for row in writes for _ in range(4)],
                  wdata=[row[1] if row else 0 for row in writes for _ in range(4)],
                  awvalid=pulse, wvalid=pulse, wstrb=[15]*n, bready=[1]*n,
                  arvalid=[0]*n, araddr=[0]*n, rready=[1]*n, word_ready=[1]*n)
    test = {"name": "control", "script": '# flow:script-v1\nrun = sim.simulate(' +
            repr(inputs) + ', units="raw", vcd=False)\n'}
    tx, _ = normalize_and_validate_ir(json.loads((directory / "difi_axil.json").read_text()))
    with tempfile.TemporaryDirectory() as tmp:
        bus, _, _, _ = replay(tx, test, simulator, Path(tmp))
    assert not any(bus["bresp"]) and not any(bus["invalid"])
    packets = []
    buf = bytearray()
    for v, w, last in zip(bus["word_valid"], bus["word"], bus["word_last"]):
        if v:
            buf.extend(w.to_bytes(4, "big"))
            if last:
                packets.append(bytes(buf))
                buf.clear()
    assert len(packets) == len(frames) and not buf
    defs = oracle.get_definitions("1.2.1")
    for packet, frame in zip(packets, frames):
        assert int.from_bytes(packet[12:16], "big") == (frame.ic << 16 | frame.pc)
        assert packet[28:] == struct.pack(f">{len(frame.body)}I", *frame.body)
        if frame.ic <= 3:
            codec = defs[{1: "context", 3: "context", 4: "version_pkt",
                          5: "command_pkt", 6: "command_pkt"}[frame.pc]]
            parsed = codec.parse(packet)
            assert not codec.validate(parsed), codec.validate(parsed)
    with tempfile.TemporaryDirectory() as tmp:
        bus = receive(receiver, packets, [], simulator, Path(tmp), "AXI-Lite metadata")
        assert [w for w, v in zip(bus["body_word"], bus["body_valid"]) if v] == [
            w for frame in frames for w in frame.body]
        assert sum(v and last for v, last in zip(bus["body_valid"], bus["body_last"])) == len(frames)
    print(f"{len(frames)} metadata packets passed TX and RX", flush=True)


def main():
    if not __debug__:
        raise RuntimeError("Run without -O so packet assertions are enabled")
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("checkout", type=Path, help="Trusted DIFI-Consortium/DIFI-Certification checkout")
    parser.add_argument("--simulator", choices=["icarus", "verilator"], default="icarus")
    args = parser.parse_args()
    if not (args.checkout / "certify_source.py").is_file():
        parser.error("Expected certify_source.py in checkout")
    sys.path.insert(0, str(args.checkout.resolve()))
    import certify_source
    graph = ROOT / "flow-hdl/public/ip/difi_tx.json"
    source = json.loads(graph.read_text(encoding="utf-8"))
    module, _ = normalize_and_validate_ir(source)
    receiver, _ = normalize_and_validate_ir(json.loads(graph.with_name("difi_rx.json").read_text()))
    control_packets(certify_source, graph.parent, receiver, args.simulator)
    external_packets(certify_source, args.checkout, receiver, args.simulator)
    for test in source["tests"]:
        with tempfile.TemporaryDirectory() as tmp:
            work = Path(tmp)
            packets, samples = transmit(module, test, args.simulator, work)
            check(certify_source, test["name"], packets, samples, work)
        if test["name"] == "iq_stream":
            programmable_tx(certify_source, graph.parent, packets, samples, args.simulator)
            with tempfile.TemporaryDirectory() as tmp:
                receive(receiver, packets, samples, args.simulator, Path(tmp), "TX to RX")


if __name__ == "__main__":
    main()
