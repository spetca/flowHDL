# Flow examples

Open a starter project from **Home → Examples**. For any other graph below, download the raw JSON file and choose **Open Project**. Only run Python tests you trust.

| Starter project | What the tests measure |
| --- | --- |
| [Moving sum](flow-hdl/public/coreModules/boxcar_moving_sum.json) | The sum of the last eight samples |
| [Frequency translator](flow-hdl/public/coreModules/frequency_translator.json) | Frequency shift, initial phase and a sweep of both with noise |
| [Channel filter](flow-hdl/public/coreModules/channel_fir30.json) | Passband gain and stopband rejection with tones and noise |

The [extended frequency translator](site/media/frequency_translator.flow) checks three frequency shifts, six starting phases and two noise seeds in one test. See [Sweeps](README.md#sweeps).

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
