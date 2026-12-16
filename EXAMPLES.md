# Flow examples

Choose **Open Project** in Flow and select a JSON file from [coreModules](flow-hdl/public/coreModules).
If you use GitHub, download the raw file first. Save edits as a separate `.flow` project.
Only run Python tests from sources you trust.

The welcome screen shows the starter projects. The other graphs are available here for debugging.
A graph with no tests can still be opened in Vectors.

## Starter projects

| Graph | Python tests |
| --- | --- |
| [boxcar_moving_sum](flow-hdl/public/coreModules/boxcar_moving_sum.json) | `boxcar_moving_sum`, `impulse`, `step` |
| [frequency_translator](flow-hdl/public/coreModules/frequency_translator.json) | `translate`, `phase_sweep`, `upconversion` |
| [channel_fir30](flow-hdl/public/coreModules/channel_fir30.json) | `impulse`, `frequency`, `tone_comb`, `broadband_noise`, `weak_signal` |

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
