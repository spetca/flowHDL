# Flow examples

Open a starter project from **Home → Examples**. For any other graph below, download the raw JSON file and choose **Open Project**. Only run Python tests you trust.

| Starter project | What the tests measure |
| --- | --- |
| [8-bit computer](#8-bit-computer) | Accumulator values, branch decisions and output timing |
| [Moving sum](flow-hdl/public/coreModules/boxcar_moving_sum.json) | The sum of the last eight samples |
| [Frequency translator](flow-hdl/public/coreModules/frequency_translator.json) | Frequency shift, initial phase and a sweep of both with noise |
| [Channel filter](flow-hdl/public/coreModules/channel_fir30.json) | Passband gain and stopband rejection with tones and noise |

The [extended frequency translator](site/media/frequency_translator.flow) checks three frequency shifts, six starting phases and two noise seeds in one test. See [Sweeps](README.md#sweeps).

## 8-bit computer

Open **Home → Examples → sap_8bit** or [download the graph](flow-hdl/public/coreModules/sap_8bit.json). Double-click **processor** to see the datapath and control logic.

In **Vectors**, leave the inputs at zero. Click **Step 1 clock** to follow the program in RAM. It computes `16 + 127 - 64`. The display changes to **79** at clock 18. The processor halts at clock 21. Vectors shows the state before each edge. The `boot` test reads it after each edge, so it sees the same events on edges 17 and 20.

### Try a saved program

In **Vectors → Vector set**, choose a program. Click **Run vector** to open the waveform. Watch `display` when `out_valid` is high.

The four Ben Eater examples adapt his [breadboard computer](https://eater.net/8bit) demos to Flow's instruction timing. Each loads 16 bytes before execution.

| Ben Eater program | What to look for |
| --- | --- |
| [28 + 14](https://www.youtube.com/watch?v=dHWFpkGsxOs) | At clock 29, the display reads 42. |
| [6 × 7](https://www.youtube.com/watch?v=Zg1NdPKoosU) | Each addition puts a new multiple of 7 on the display. The sixth gives 42. |
| [Fibonacci](https://www.youtube.com/watch?v=a73ZXDJtU48) | The sequence starts with 0, 1, 1. At clock 228, it reaches 233. The next sum sets carry and stops the program. |
| [Up / down](https://www.youtube.com/watch?v=Zg1NdPKoosU) | The counter climbs from 0 to 255 and returns to 0. Look for two writes of 255 as it reverses. |

**Boot program** runs the initial contents of RAM. **Six-step jump** loads the alternate instruction set example described below.

### Load a program

Each byte contains a four-bit opcode followed by a four-bit operand. Instructions and data share 16 bytes of RAM.

1. In **Testbench**, open **countdown**. Its first byte, `0x53`, loads 3 into the accumulator.
2. Set `program_write` high for one clock per byte. Drive `program_addr` and `program_data` together.
3. Set `program_write` low to start at address 0. Read `display` when `out_valid` is high.

Pulse `restart` for one clock to run again. The registers clear and RAM keeps its contents.

| Opcode | Instruction | Effect |
| --- | --- | --- |
| 0 | NOP | Advance to the next instruction. |
| 1, 4 | LDA, STA | Load A from memory or store A at the operand address. |
| 2, 3 | ADD, SUB | Add or subtract a byte from memory. A keeps the low eight bits. |
| 5 | LDI | Load the four-bit operand into A. |
| 6, 7, 8 | JMP, JC, JZ | Jump unconditionally, on carry or on zero. |
| E | OUT | Copy A to the display. Pulse `out_valid` for one clock. |
| F | HLT | Hold the processor at step 7 until restart or a program write. |

Only ADD and SUB update the flags. SUB sets carry when no borrow occurs. Unused opcodes act as NOPs.

### Two instruction sets

With `six_step` low, the processor follows the instruction timings of [EnigmaCurry/SAP](https://github.com/EnigmaCurry/SAP/tree/ba92dbcad33b5573dab07c12568e8f72288a567e). LDA and STA take four clocks. ADD and SUB take five. The remaining instructions take three.

Flow connects the jump input to the program counter and zero-extends immediate values. The reference leaves these paths incomplete. Flow uses unsigned carry for JC. The reference ALU reports signed overflow. The **countdown** and **carry** tests check these differences.

For [TheSUPERCD’s computer](https://github.com/TheSUPERCD/8bit_MicroComputer_Verilog/tree/7b2407a361a6cc749e8f2b9ce9fcccf95fb2a090), hold `six_step` high throughout the run. Opcode 4 becomes JMP. Codes 5 through D act as NOPs. Each instruction takes six clocks except HLT, which stops at its third step. Run **six_step_jump** to see the display change to 5 and then 21.

## More graphs

**Counters** · [Stop counter](flow-hdl/public/coreModules/stop_counter.json) · [Rollover counter](flow-hdl/public/coreModules/rollover_counter.json)

**FIR filters** · [FIR filter](flow-hdl/public/coreModules/fir_filter.json) · [Complex low-pass FIR](flow-hdl/public/coreModules/fir4_complex.json) · [Halfband filter](flow-hdl/public/coreModules/halfband_filter.json) · [Programmable FIR](flow-hdl/public/coreModules/programmable_fir.json) · [Serial FIR](flow-hdl/public/coreModules/serial_fir.json) · [DA FIR](flow-hdl/public/coreModules/da_fir.json)

**IIR filters and decimation** · [Lowpass IIR](flow-hdl/public/coreModules/lowpass_iir.json) · [IIR average](flow-hdl/public/coreModules/iir_average.json) · [CIC decimator](flow-hdl/public/coreModules/cic_decimator.json)

**Adaptive filters** · [LMS filter](flow-hdl/public/coreModules/lms_filter.json) · [NLMS filter](flow-hdl/public/coreModules/nlms_filter.json) · [Complex LMS](flow-hdl/public/coreModules/complex_lms.json)

**Oscillators** · [Complex NCO](flow-hdl/public/coreModules/nco_complex.json) · [NCO tone generator](flow-hdl/public/coreModules/nco_tone_gen.json) · [DDS synthesizer](flow-hdl/public/coreModules/dds_synthesizer.json) · [Waveform generator](flow-hdl/public/coreModules/waveform_generator.json) · [Quadrature oscillator](flow-hdl/public/coreModules/quadrature_oscillator.json)

**Phase and rotation** · [NCO address](flow-hdl/public/coreModules/nco_address.json) · [Phase to complex](flow-hdl/public/coreModules/phase_to_complex.json) · [CORDIC rotator](flow-hdl/public/coreModules/cordic_rotator.json) · [CORDIC sine and cosine](flow-hdl/public/coreModules/cordic_sincos.json)

**Transforms and receivers** · [4-point FFT](flow-hdl/public/coreModules/default_flow.json) · [FFT-64](flow-hdl/public/coreModules/fft_64.json) · [Hopping receiver](flow-hdl/public/coreModules/hopping_receiver.json) · [Complex pipeline](flow-hdl/public/coreModules/complex_pipeline.json)

**Arithmetic** · [Integer square root](flow-hdl/public/coreModules/integer_sqrt.json) · [Restoring divider](flow-hdl/public/coreModules/divider_restoring.json) · [Newton reciprocal](flow-hdl/public/coreModules/reciprocal_newton.json) · [Rounding modes](flow-hdl/public/coreModules/rounding_modes.json)

**Logic and memory** · [BCD converter](flow-hdl/public/coreModules/bcd_converter.json) · [Booth multiplier](flow-hdl/public/coreModules/booth_multiplier.json) · [Carry save adder](flow-hdl/public/coreModules/carry_save_adder.json) · [Circular buffer](flow-hdl/public/coreModules/circular_buffer.json) · [CSD multiplier](flow-hdl/public/coreModules/csd_multiplier.json)

**DIFI** · [Duplex core](flow-hdl/public/ip/difi_core.json) · [Transmitter](flow-hdl/public/ip/difi_tx.json) · [Receiver](flow-hdl/public/ip/difi_rx.json) · [Framer](flow-hdl/public/ip/difi_framer.json) · [I/Q packer](flow-hdl/public/ip/difi_pack.json) · [Timebase](flow-hdl/public/ip/difi_time.json) · [AXI4-Lite transmitter](flow-hdl/public/ip/difi_axil.json)

For either counter, **Configure generator** sets the bit width. A 2-bit counter reaches 3. Stop holds there until reset. Rollover returns to zero on the next enabled clock.

See [DIFI interfaces and verification](scripts/difi/README.md) for the register map and AXI export commands.

## Fixed streaming modules

Each module includes a timing test for its [OpenCores interface](NOTICE).

| Module | What the test checks |
| --- | --- |
| [`cic_decimate4`](flow-hdl/public/ip/cic_decimate4.json) | Output timing relative to the downsampling strobe |
| [`cic_interpolate4`](flow-hdl/public/ip/cic_interpolate4.json) | Impulse response at four times the input rate |
| [`hilbert_11`](flow-hdl/public/ip/hilbert_11.json) | Opposite signs on either side of the center tap |
| [`fft64_stream`](flow-hdl/public/ip/fft64_stream.json) | All 64 bins of an impulse in the registered memory configuration |
| [`lms_equalizer`](flow-hdl/public/ip/lms_equalizer.json) | Delay and sign of the training error |
| [`pid_wishbone`](flow-hdl/public/ip/pid_wishbone.json) | Acknowledged writes and the first valid control value |

For the streaming FFT, pulse `start` one enabled clock **before** the first input. The configurable `fft_64` takes `sync` **with** the first sample.
