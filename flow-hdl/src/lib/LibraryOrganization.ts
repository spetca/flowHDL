/** Discovery policy is separate from registration/import compatibility. */
export const isDiscoverableBlock = (id: string): boolean =>
    !['fft', 'cordic', 'nco', 'blackbox', 'fir'].includes(id);

export const starterExamples = ['boxcar_moving_sum','frequency_translator','channel_fir30'];

/** Reusable modules remain available independently of the starter projects. */
export const isStandardModule = (id: string): boolean =>
    ['nco_complex', 'phase_to_complex', 'nco_address', 'fir_filter',
     'dds_synthesizer', 'waveform_generator', 'quadrature_oscillator', 'cic_decimator', 'cordic_rotator',
     'boxcar_moving_sum', 'iir_average', 'halfband_filter', 'programmable_fir', 'lowpass_iir', 'serial_fir',
     'fft_64', 'lms_filter', 'nlms_filter', 'complex_lms', 'divider_restoring', 'integer_sqrt', 'booth_multiplier', 'csd_multiplier',
     'carry_save_adder', 'bcd_converter', 'da_fir', 'reciprocal_newton', 'cordic_sincos'].includes(id);
