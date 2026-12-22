# Flow examples

Flow can open any JSON file in [coreModules](flow-hdl/public/coreModules) through **Open Project**. If you’re browsing on GitHub, download the raw file first.

Save your changes in a separate `.flow` project.
Only run Python tests from sources you trust.

The welcome screen shows the starter projects. The other graphs are available here for debugging.
A graph with no tests can still be opened in Vectors.

For long tests, use `run = sim.simulate(inputs, capture="ports", vcd=False)`.
This keeps each input and output sample for RTL comparison and skips internal
traces and waveform recording. Omit both options when you need to inspect
internal signals. The script result limit is 128 MiB.

## Starter projects

| Graph | Python tests |
| --- | --- |
| [boxcar_moving_sum](flow-hdl/public/coreModules/boxcar_moving_sum.json) | `boxcar_moving_sum`, `impulse`, `step` |
| [frequency_translator](flow-hdl/public/coreModules/frequency_translator.json) | `translate`, `phase_sweep`, `upconversion` |
| [channel_fir30](flow-hdl/public/coreModules/channel_fir30.json) | `impulse`, `frequency`, `tone_comb`, `broadband_noise`, `weak_signal` |

## Counters

The [Stop Counter](flow-hdl/public/coreModules/stop_counter.json) holds its terminal count until reset. The [Rollover Counter](flow-hdl/public/coreModules/rollover_counter.json) returns to zero on the next enabled edge. Both assert `terminal` at the limit. Synchronous reset takes priority over `enable`.

Select a counter on the graph and choose **Configure generator**. Set `width` to the number of unsigned bits. The default `terminalCount` of −1 uses every bit pattern. For a decimal counter, set `width` to 4 and `terminalCount` to 9.

## Filters and sample rates

| Graph | Python tests |
| --- | --- |
| [FIR LP Complex](flow-hdl/public/coreModules/fir4_complex.json) | `two_tone_fft`, `noise_response`, `stopband_check` |
| [fir_filter](flow-hdl/public/coreModules/fir_filter.json) | None |
| [halfband_filter](flow-hdl/public/coreModules/halfband_filter.json) | `halfband_filter` |
| [programmable_fir](flow-hdl/public/coreModules/programmable_fir.json) | `programmable_fir` |
| [serial_fir](flow-hdl/public/coreModules/serial_fir.json) | `serial_fir` |
| [da_fir](flow-hdl/public/coreModules/da_fir.json) | `da_fir` |
| [cic_decimator](flow-hdl/public/coreModules/cic_decimator.json) | `cic_decimator` |
| [lowpass_iir](flow-hdl/public/coreModules/lowpass_iir.json) | `lowpass_iir` |
| [iir_average](flow-hdl/public/coreModules/iir_average.json) | `iir_average` |

## DIFI modules

Open **Home → Modules → difi_core** to run the duplex design on its own.
In **Results**, choose **Run all with co-simulation**. Open `signed_loopback`
to see a context configure the receiver for 12-bit samples. The test pauses
the receiver while a sample spans two words, then checks the signed output.

Dragging a module onto another graph creates an instance. Wire every input
before generating HDL. Use a constant for an unused input. To experiment
with the supplied tests, open the standalone module from Home instead.

### Packet interfaces

Each instance handles one stream per direction on a common clock. Keep
`loopback` and the RX stream ID stable until the packet and its samples drain.
One packet is one UDP payload. Supply network transport separately. A transfer
occurs at the rising edge with valid and ready high. Hold data and last steady
while stalled. The first byte occupies bits 31 through 24.

| Module | Use |
| --- | --- |
| [difi_core](flow-hdl/public/ip/difi_core.json) | Connect independent TX and RX streams or set `loopback=1` to connect them internally through a one-word buffer. External RX ready and TX valid go low in loopback. |
| [difi_rx](flow-hdl/public/ip/difi_rx.json) | Match `stream_id`. Drive `word`, `word_valid` and `word_last`. Assert `iq_ready` to take signed samples and `meta_ready` to take context and control body words. |
| [difi_framer](flow-hdl/public/ip/difi_framer.json) | Pulse `start` while idle. The descriptor sets the seven header words. Stream exactly `packet_words - 7` body words. A rejected descriptor pulses `invalid`. |
| [difi_pack](flow-hdl/public/ip/difi_pack.json) | Set `bit_depth` to 4 through 16. Drive signed values in range. The packer takes the low bits of I then Q. Assert `iq_last` with the final pair. |
| [difi_time](flow-hdl/public/ip/difi_time.json) | Set `period_ps, remainder = divmod(10**12, rate_hz)`. Pulse `load` with an initial timestamp. Pulse `advance` per accepted pair. Set `sample_count=1` for fractions in samples. |
| [difi_axil](flow-hdl/public/ip/difi_axil.json) | AXI4-Lite transmitter with a one-word body queue. Use full 32-bit aligned writes. |
| [difi_tx](flow-hdl/public/ip/difi_tx.json) | Fixed 16-bit Basic Data Plane transmitter with built-in context. |

Open `transmitter` inside `difi_core` to follow the sample path. The
`sample_packer` registers each aligned pair before `word_assembly`
inserts it into the payload. A two-word queue holds packed words while
the framer sends the header. The framer registers the last-word flag and
holds it with the word until the receiver accepts it.

Run `width_sweep` in `difi_core` to see 13 packets with component widths
from 4 through 16 bits. The transmitter captures the field shift on
`tx_start`, so the width pins can change while the packet is in flight.
Open `sample_packer → signed_fields → align_q` to see how Q moves
directly into position below I. The test checks every payload word
against the signed input samples, including the padding at the end.

The TX framer captures a descriptor while checking it. Only an accepted
descriptor starts a packet. During the first header word, the framer
computes the counter value that marks the penultimate word.

On RX, open `decode → timestamp_check` to see how the receiver checks a
picosecond timestamp as its two words arrive. The verdict waits for the
first body transfer, even if the input pauses. Run `fraction_guard` to
check the one-second boundary and recovery after a truncated header.

Inside `decode`, `context_commit` waits for
the zero trailer before applying the new sample width. Run `context_guard`
to see the old width survive a stalled or rejected context.

In `unpack_samples`, `append_position` tracks the offset for the next
word. It advances only when a pair leaves the buffer and starts fresh
when the empty buffer takes a word. The payload registers hold the word and
its width together while `unpack_samples` drains earlier pairs. With 16-bit
samples and no stalls, a payload word accepted at edge N transfers as I/Q
at edge N+2. The standalone `difi_pack` has the same two-edge latency in
the other direction. Both can sustain one 16-bit pair per clock. For a
12-bit example, run `stalls` in `difi_pack` and inspect the final 24 padding bits.

The duplex TX uses the framer ports with a `tx_` prefix. Set `tx_pairs=0`
for externally supplied bodies, including context. For data, set `tx_pairs`
to 1 through 32767 and `tx_bits` to 4 through 16 before starting. Supply
`tx_i` and `tx_q` with `tx_iq_valid` until `tx_iq_ready` accepts each pair.
The core calculates length and padding. Basic class 0 requires a whole
number of 32-bit words. Send a matching context before changing width.
Use TSI 1 for UTC, 2 for GPS or 3 for POSIX. TSF 1 counts samples and
TSF 2 counts picoseconds. Capture the time of the first sample at start.

RX defaults to 16 bits. With a ready sink it accepts one 16-bit I/Q pair per
clock. Narrower formats can stall while several pairs drain from a word. Buffer incoming datagrams if your
source cannot stall. Samples and body words stream out before the entire
packet has been checked. Commit them on `packet_ok` or discard them on
`packet_error`. These flags check framing and the supported format fields.
Inspect `sequence_gap` separately for data discontinuities. The last good
context remains active after a malformed context.

### Export DIFI for an AXI design

Open **Modules → difi_core** from the home screen. Choose **Export AXI**
beside **Show HDL**. The ZIP includes the current graph's Verilog, an
interface guide and a Vivado packaging script. Run the script from the
extracted folder with your target part. Check interface inference and
timing constraints in Vivado before using the IP on hardware.

| Top module | Interfaces |
| --- | --- |
| `difi_tx_axis` | Sample input to DIFI packet output |
| `difi_rx_axis` | Packet input to I/Q and metadata outputs |
| `difi_duplex_axis` | Both paths with independent streams |
| `difi_subsystem` | Both paths with AXI4-Lite configuration and counters. Includes a Python MMIO driver. |

Choose 32, 64 or 128 packet bits. Select **Separate packet clock** for
asynchronous FIFOs between `packet_aclk` and `aclk`. The packet bus carries
the DIFI payload with the first byte in the low lane. By default the core processes
one 32-bit word per clock, even on a wider packet bus. All sources must
honor TREADY. Use an upstream buffer sized for the worst stall if your
source cannot pause.

TX has two banks of up to 1,024 signed 16-bit I/Q pairs each. TLAST closes
a frame. TX can fill the next bank while transmitting and lowers TREADY
when both banks are full. It sends Basic context before the first packet
and every 128 data packets by default. Set the interval in the subsystem
or use the native graph for custom scheduling and other packet classes.
The stream shells do not implement Ethernet, UDP or a time source.

### Two I/Q lanes per clock

In **Export AXI**, select **Two I/Q lanes** to use 64-bit sample and packet
streams. Each lane runs the exported graph. Both lanes see the same header
and transfer their samples together. The adapter adjusts the length for
each lane internally and sends one DIFI header with the original sample count.

Put the earlier sample in bits 31:0 and the next in bits 63:32. Within
each sample, I occupies the upper 16 bits and Q the lower 16. Drive
TKEEP with `0xff` for two samples or `0x0f` for a single sample on TLAST.
For narrower RX formats only the low lane is valid. Check TKEEP on every beat.
Keep the frame size constant within a stream for the consortium decoder.
If you edit the graph, keep both lanes' handshake timing independent of sample values.

```sh
flow-build/.venv/bin/python scripts/export_axi.py --profile difi_duplex_axis --width 64 --lanes 2 --output dual.zip
```

Run `scripts/test_difi_lanes.py` to check the transmitted bytes and recovered
samples with Icarus Verilog. The test measures steady-state packet spacing
with a ready sink. Budget additional time for context packets and stalls.

### Single-lane export

To export the stock graph from the repository root, run

```sh
flow-build/.venv/bin/python scripts/export_axi.py --profile difi_subsystem --width 64 --async-packets --output difi.zip
```

Run `scripts/test_difi_axis.py` with the same Python interpreter and Icarus
on PATH to test the generated ZIPs. Its TX test measures the interval between
data packets with the output always ready. With 256 pairs per packet it
takes 266 clocks in steady state, excluding context packets. At 240 MHz
that would give about 231 MS/s. Sustaining 240 MS/s needs at least 249.375 MHz
under those conditions, plus margin for context and stalls. This calculation
assumes the implementation meets timing on your FPGA.

### AXI4-Lite and host control

| Byte offset | Register |
| --- | --- |
| 0 | Packet class [3:0], information class [12:4], TSI [14:13], TSF [16:15], pad count [21:17] |
| 4 | Total packet length in 32-bit words including the header |
| 8 | Stream ID |
| 12 | Integer seconds |
| 16, 20 | Fraction high word, then low word |
| 24 | Body data. Wait for status bit 1 to clear before each write. |
| 28 | Write 1 to start. Read bit 0 for busy, bit 1 for a queued word and bit 2 for a rejected descriptor. |

The optional [Python host driver](scripts/difi_control.py) uses blocking
`write(offset, value)` and `read(offset)` callbacks. Check AXI responses
in those callbacks. Reset after an aborted upload. For example, to send
a context with a 1 MHz sample rate, use

```python
from scripts.difi_control import context

packet = context(ic=0, bits=12, sample_rate=1_000_000,
                 bandwidth=800_000, rf_hz=1_950_000_000)
packet.submit(write, read, sid=7, time=(12, 0))
```

The host supplies version and timing messages. It also handles capability
queries and replies for a discrete RF profile. Call `SinkLink.poll` with
monotonic nanoseconds to schedule status reports. The application must
connect RX body words to the host and check requested parameters against
the device. Feed context errors into `SinkLink.context` before releasing data.

### Interoperability limits

The hardware frames packet classes 0 through 9. It does not implement a
complete autonomous DIFI endpoint. Flow control still needs a device-specific
buffer policy and a clock source. Long capability replies cover a discrete
profile. Range negotiation, automatic source recovery and on-device
interoperability remain unverified.

The 1.3.0 document has conflicting lengths. Timing uses 21 words as in
the consortium codec. The short query uses the 12-word header length
without the extra calibration fields shown below it. The status layout
skips word 13. The host writes zero there to preserve the indicated
15, 17 or 21 words. Confirm these choices with the peer before deployment.

### Fixed transmitter

Drag **DIFI transmitter** from **Modules** into a design. To run the five testbenches,
open [difi_tx.json](flow-hdl/public/ip/difi_tx.json) with **Open Project**.
In **Results**, choose **Run all with co-simulation** to compare the generated
Verilog with Flow.

This module implements the transmit packet format for DIFI 1.3.0 Basic Data Plane
(information class 0). It emits 32-bit words, most significant byte first.
Each completed packet is one UDP payload. Supply the UDP/IP transport and packet
schedule outside the module. Use one instance per stream.

| Port | How to use it |
| --- | --- |
| `start`, `busy` | Pulse `start` for one clock while `busy` is low. The module ignores new requests while busy. |
| `stream_id`, `utc_seconds`, `picoseconds` | Set these before the start edge. Use a 32-bit stream ID, 32-bit UTC seconds and 0 to 999,999,999,999 picoseconds. For data, supply the first sample’s time. |
| `context_packet` | Use 1 for a 27-word context packet (class 1). Use 0 for a 263-word data packet (class 0). |
| `i_sample`, `q_sample`, `iq_valid`, `iq_ready` | Hold a signed 16-bit pair and `iq_valid` until an edge with `iq_ready` high. Each data packet consumes 256 pairs. |
| `word`, `word_valid`, `word_ready`, `word_last` | Accept a word on a rising edge with both valid and ready high. `word_last` marks the final transfer. Lower `word_ready` to stall. |

Start with a context packet. The fixed profile describes a 1 MS/s stream at
1.95 GHz RF with an 800 kHz bandwidth and zero IF. Schedule subsequent context
packets as required by the receiver. Advance data timestamps by 256 microseconds
per contiguous packet. The caller handles seconds rollover. Reset aborts a
partial packet and clears both sequence counters. Discard the incomplete datagram.

Open `framing` to inspect the word counter and the one-sample buffer control.
Open `metadata` to see the header fields and independent sequence counters.
`packet_header` captures the timestamp and stream ID. Open `signal_context`
to inspect `frequencies`, `levels_and_rate` or `sample_format`. The top-level
`serialize` mux selects between metadata and the output of `pack_iq`.

### Check against the consortium tools

The bundled tests cover context fields, signed I/Q ordering, stalls, reset
and sequence wrap. The independent check below reads the actual RTL bus
before each edge and passes completed packets to the consortium’s
[certify_source.py](https://github.com/DIFI-Consortium/DIFI-Certification/blob/91fe9ffe4fdd062744a286dff45f0215a9a6be01/certify_source.py).
It also compares decoded I/Q pairs with accepted inputs and corrupts the
organization identifier to confirm rejection.

The [DIFI 1.3.0 standard](https://dificonsortium.org/standards/) defines these
packet layouts in tables 4-8 and 4-13. The pinned checker supports the shared
1.2.1 fields. These offline tests do not establish full 1.3.0 certification.
The fixed transmitter excludes version flows, timing control and sample-count classes.

The same script sends control messages through the AXI4-Lite interface.
It compares the resulting metadata with RX output and runs the consortium
codecs for the common context, version and upstream timing fields. The
1.3-only messages receive round-trip checks. For each consortium packet
capture the script takes one context and one data packet from the same
stream. It replays context first and checks every received sample against
the consortium decoder.

After Flow setup, run the following from the repository root with Icarus and
[uv](https://docs.astral.sh/uv/) installed. Use a separate checkout for the
consortium code. The extra Python dependencies stay outside Flow’s runtime.

```sh
git clone https://github.com/DIFI-Consortium/DIFI-Certification.git ../DIFI-Certification
git -C ../DIFI-Certification checkout 91fe9ffe4fdd062744a286dff45f0215a9a6be01
uv run --no-project --python flow-build/.venv/bin/python --with-requirements ../DIFI-Certification/requirements.txt python scripts/check_difi.py ../DIFI-Certification
```

Add `--simulator verilator` to the last command to check Verilator instead.

## Oscillators and rotation

| Graph | Python tests |
| --- | --- |
| [dds_synthesizer](flow-hdl/public/coreModules/dds_synthesizer.json) | `dds_synthesizer`, `quarter_turns`, `phase_offset` |
| [nco_complex](flow-hdl/public/coreModules/nco_complex.json) | None |
| [NCO Tone Generator](flow-hdl/public/coreModules/nco_tone_gen.json) | `FFT Bin Test` |
| [nco_address](flow-hdl/public/coreModules/nco_address.json) | None |
| [phase_to_complex](flow-hdl/public/coreModules/phase_to_complex.json) | None |
| [waveform_generator](flow-hdl/public/coreModules/waveform_generator.json) | `waveform_generator` |
| [quadrature_oscillator](flow-hdl/public/coreModules/quadrature_oscillator.json) | `quadrature_oscillator` |
| [cordic_rotator](flow-hdl/public/coreModules/cordic_rotator.json) | `cordic_rotator` |
| [cordic_sincos](flow-hdl/public/coreModules/cordic_sincos.json) | `cordic_sincos` |

## Transforms and receivers

| Graph | Python tests |
| --- | --- |
| [fft4](flow-hdl/public/coreModules/default_flow.json) | `fft4_vs_numpy` |
| [fft_64](flow-hdl/public/coreModules/fft_64.json) | `fft_64` |
| [hopping_receiver](flow-hdl/public/coreModules/hopping_receiver.json) | `drive_sim_plot` |
| [complex_pipeline](flow-hdl/public/coreModules/complex_pipeline.json) | `drive_sim_plot` |

## Adaptive filters

| Graph | Python tests |
| --- | --- |
| [lms_filter](flow-hdl/public/coreModules/lms_filter.json) | `lms_filter` |
| [nlms_filter](flow-hdl/public/coreModules/nlms_filter.json) | `nlms_filter` |
| [complex_lms](flow-hdl/public/coreModules/complex_lms.json) | `complex_lms` |

## Arithmetic and memory

| Graph | Python tests |
| --- | --- |
| [bcd_converter](flow-hdl/public/coreModules/bcd_converter.json) | `bcd_converter` |
| [booth_multiplier](flow-hdl/public/coreModules/booth_multiplier.json) | `booth_multiplier` |
| [carry_save_adder](flow-hdl/public/coreModules/carry_save_adder.json) | `carry_save_adder` |
| [circular_buffer](flow-hdl/public/coreModules/circular_buffer.json) | `drive_sim_plot` |
| [csd_multiplier](flow-hdl/public/coreModules/csd_multiplier.json) | `csd_multiplier` |
| [divider_restoring](flow-hdl/public/coreModules/divider_restoring.json) | `divider_restoring` |
| [integer_sqrt](flow-hdl/public/coreModules/integer_sqrt.json) | `integer_sqrt`, `square_boundaries`, `input_limits` |
| [reciprocal_newton](flow-hdl/public/coreModules/reciprocal_newton.json) | `reciprocal_newton` |
| [rounding_modes](flow-hdl/public/coreModules/rounding_modes.json) | `rounding_modes` |

The [extended frequency translator](site/media/frequency_translator.flow) includes six phase settings.
Copy that project to a working folder before opening it. Flow autosaves changes to `.flow` files.

## Fixed streaming modules

Open **Modules** and select a module by name. Each of these [Flow graphs](flow-hdl/public/ip) includes a Python test named `timing`. The test uses the fixed interface of the corresponding OpenCores design. See [NOTICE](NOTICE) for the upstream revisions.

| Module | What the test checks |
| --- | --- |
| `cic_decimate4` | Output timing relative to the downsampling strobe |
| `cic_interpolate4` | Impulse response at four times the input rate |
| `hilbert_11` | Opposite signs on either side of the center tap |
| `fft64_stream` | All 64 bins of an impulse in the registered memory configuration |
| `lms_equalizer` | Delay and sign of the training error |
| `pid_wishbone` | Acknowledged writes and the first valid control value |

For the streaming FFT, pulse `start` one enabled clock **before** the first input. The configurable `fft_64` takes `sync` **with** the first sample.
