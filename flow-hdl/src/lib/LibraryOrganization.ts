import {blockContractCatalog} from './BlockContracts.ts';

/** Whether the library offers a block. Designs that already use it still open. */
export const isDiscoverableBlock = (id: string): boolean => blockContractCatalog.blocks[id]?.inLibrary !== false;

export const moduleFolders = ['coreModules', 'ip'] as const;

export const starterExamples = ['boxcar_moving_sum','frequency_translator','channel_fir30','sap_8bit'];

/** Reusable modules remain available independently of the starter projects. */
export const isStandardModule = (id: string): boolean =>
    ["cic_decimate4","cic_interpolate4","hilbert_11","lms_equalizer","fft64_stream","pid_wishbone",
     'difi_core', 'difi_rx', 'difi_framer', 'difi_pack', 'difi_time', 'difi_axil', 'difi_tx', 'nco_complex', 'phase_to_complex', 'nco_address', 'fir_filter',
     'stop_counter', 'rollover_counter', 'quadrature_oscillator', 'cic_decimator', 'cordic_rotator',
     'boxcar_moving_sum', 'iir_average', 'halfband_filter', 'programmable_fir', 'lowpass_iir', 'serial_fir',
     'fft_64', 'lms_filter', 'nlms_filter', 'complex_lms', 'divider_restoring', 'integer_sqrt', 'cordic_sincos'].includes(id);

/** One-line definitions shared by the picker, Home and the web catalog. */
export const libraryDescriptions: Readonly<Record<string, string>> = {
    ...Object.fromEntries(Object.entries(blockContractCatalog.blocks).flatMap(([id, {summary}]) => summary ? [[id, summary]] : [])),
    "stop_counter": "Counts up to a limit and holds it until reset.",
    "rollover_counter": "Counts up to a limit and starts again at zero.",
    "difi_core": "Sends and receives DIFI packets on independent 32-bit interfaces.",
    "difi_rx": "Extracts signed I/Q samples and metadata from a DIFI stream.",
    "difi_framer": "Adds a seven-word header to a DIFI packet.",
    "difi_pack": "Packs signed I/Q samples into network-order words.",
    "difi_time": "Tracks sample count or elapsed time in picoseconds.",
    "difi_axil": "Controls a DIFI transmitter over AXI4-Lite.",
    "difi_tx": "Encodes DIFI Basic Data Plane context and 16-bit I/Q packets.",
    "nco_complex": "Generates a complex sinusoid from a tuning word.",
    "phase_to_complex": "Converts a phase word into a complex sample.",
    "nco_address": "Decodes a phase into quarter-wave lookup addresses and signs.",
    "quadrature_oscillator": "Generates sine and cosine together by recursive rotation.",
    "fir_filter": "Applies a configurable finite impulse response filter.",
    "boxcar_moving_sum": "Sums the latest eight samples.",
    "cic_decimator": "Reduces the sample rate by eight using integrators and comb filters.",
    "halfband_filter": "Filters a signal with a symmetric 31-tap halfband response.",
    "iir_average": "Smooths a signal with an exponential average.",
    "lowpass_iir": "Filters samples with a programmable low-pass response.",
    "programmable_fir": "Filters data using four parallel coefficient inputs.",
    "serial_fir": "Shares one multiplier across eight filter taps.",
    "lms_filter": "Adjusts filter weights using the least mean squares algorithm.",
    "nlms_filter": "Scales each weight update by the input energy.",
    "complex_lms": "Learns a complex response from paired I and Q samples.",
    "fft_64": "Computes a streaming FFT or inverse FFT of 4 to 4096 points.",
    "cordic_rotator": "Rotates a two-dimensional vector with shift-and-add stages.",
    "cordic_sincos": "Calculates scaled sine and cosine by rotating a vector.",
    "cic_decimate4": "Reduces the sample rate by a factor of four.",
    "cic_interpolate4": "Produces four output samples for each input sample.",
    "hilbert_11": "Computes the quadrature component of a real signal.",
    "lms_equalizer": "Adapts a five-tap filter to a training signal.",
    "fft64_stream": "Computes a forward 64-point transform of signed complex samples.",
    "pid_wishbone": "Calculates a control value on each measurement write.",
    "divider_restoring": "Divides unsigned integers and returns the remainder.",
    "integer_sqrt": "Finds the integer square root and remainder.",
    "frequency_translator": "Shifts the frequency of a complex signal with an NCO.",
    "channel_fir30": "Applies a low-pass FIR filter to a complex signal."
};
