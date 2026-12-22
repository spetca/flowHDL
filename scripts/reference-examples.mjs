import katex from '../flow-hdl/node_modules/katex/dist/katex.mjs';

// Shared by the desktop Open docs dialog and the static reference page.
const header = [
    ['1','Header','Type and flags [31:24], TSI [23:22], TSF [21:20], packet count [19:16], total words [15:0].'],
    ['2','Stream ID','Match this 32-bit value at both ends.'],
    ['3','Class ID, high','Pad count [31:27], zero [26:24], DIFI OUI 0x6A621E [23:0].'],
    ['4','Class ID, low','Information class [31:16] selects the stream profile. Packet class [15:0] tells you how to read this body.'],
    ['5','Whole seconds','TSI 1 means UTC, 2 means GPS and 3 means POSIX.'],
    ['6, 7','Fraction','The upper word comes first. TSF 1 counts samples since the whole second, while TSF 2 counts picoseconds.'],
    ['8 through N','Body','For signal data, start decoding I and Q here. For context, start with the context indicator field.']
];
const context = [
    ['8','Context indicator','0xFBB98000 on the first context. The top bit clears to give 0x7BB98000 when unchanged.'],
    ['9','Reference point','The bundled transmitter sends 75.'],
    ['10–11','Bandwidth','800,000 Hz'],
    ['12–13','IF reference','0 Hz'],
    ['14–15','RF reference','1,950,000,000 Hz'],
    ['16–17','IF band offset','Signed frequency offset from the IF reference.'],
    ['18, 19','Signal levels','Word 18 holds scaling and reference level. Word 19 holds the two gain fields.'],
    ['20–21','Sample rate','1,000,000 complex samples per second'],
    ['22–23','Time adjustment','Signed offset in femtoseconds.'],
    ['24, 25','Timing and state','Calibration time followed by state and event indicators.'],
    ['26–27','Payload format','0xA00003CF 00000000 for packed 16-bit I/Q. The 12-bit loopback uses 0xA00002CB 00000000.']
];
const classes = [
    ['0 / 1','Data / context','Picoseconds. Basic data uses information class 0.'],
    ['2 / 3','Data / context','Sample count. Use matching context to interpret the stream.'],
    ['4','Version context','Body describes the protocol version. It does not set the I/Q width.'],
    ['5 / 6','Timing control','Sample count / real time. Supply the control fields as body words.'],
    ['7 / 8','Capabilities','Sink query / response. The host supplies the link negotiation logic.'],
    ['9','Status','The host builds the status report body.']
];
const map = [
    ['31:28',4,'Type','1'],['27:24',4,'Flags','8'],['23:22',2,'TSI','1'],['21:20',2,'TSF','2'],
    ['19:16',4,'Count','0'],['15:0',16,'Words','8']
];
function packetDiagram() {
    return '<figure class="word-map"><figcaption>Word 1 of an eight-word data packet · 0x18600008</figcaption><div>'+
        map.map(([range,width,label,value])=>'<span style="grid-column:span '+width+'"><small>'+range+'</small><b>'+label+'</b>'+value+'</span>').join('')+
        '</div></figure>';
}
const examples = [
    ['1','18600008','Data, UTC, picoseconds, packet count 0, eight words total.'],
    ['2','00000007','Stream 7.'],
    ['3','006A621E','No padding.'],
    ['4','00000000','Basic data plane, signal data.'],
    ['5','00000014','20 whole seconds.'],
    ['6, 7','00000000 00000003','3 picoseconds past the second.'],
    ['8','1234FFFF','I = 4660, Q = −1. Assert last on this word.']
];
const packed = [
    ['1','8007FFFF','I₀ = 0x800, Q₀ = 0x7FF, then the first eight bits of I₁.'],
    ['2','F001002F','The rest of I₁, all of Q₁ and I₂, then four bits of Q₂.'],
    ['3','FD000007','The rest of Q₂ followed by I₃ and Q₃. No padding.']
];
export function packetReference(id,{section,paragraph:p,table}) {
    if(!id.startsWith('difi_')) return '';
    const core=id==='difi_core', rx=id==='difi_rx', tx=id==='difi_tx';
    if(id==='difi_time') return section('From sample index to timestamp',
        p('At R samples per second, sample n arrives n / R seconds after sample zero. The timebase keeps the fractional part of each sample period so rounding errors don’t accumulate.')+
        table(['Mode','Word 5','Words 6 and 7'],[
            ['TSF 1','Seconds','Sample index within this second. Wrap at R.'],
            ['TSF 2','Seconds','Picoseconds within this second. Wrap at 10¹².']])+
        p('The packet timestamp belongs to its first I/Q pair. Time advances once per accepted pair, even when one word holds several pairs. A stall leaves the timestamp unchanged. See DIFI 1.3.0 §4.1.'));
    let out='';
    if(id!=='difi_pack'){
        const pins=core?'A transfer on `tx_word` needs both `tx_valid` and `tx_ready`. The same rule applies to `rx_word` with `rx_valid` and `rx_ready`. The last transfer carries `tx_last` or `rx_last` for its direction.':rx?
            'The first transfer on `word` carries the header and the last carries `word_last`. Each transfer requires both `word_valid` and `word_ready`.':
            'Read `word` when `word_valid` and `word_ready` are high. The transfer with `word_last` ends the packet.';
        out+=section(core?'Packet input and output':rx?'Packet input':'Packet output',
            p(pins+' Each word carries 32 bits, most significant byte first. The packet begins at the DIFI header, so your network interface handles UDP.')+
            p('The seven-word prologue starts with the first accepted transfer (word 1 in DIFI 1.3.0, Table 4-3). Only accepted transfers advance the word count.')+
            (tx?'':packetDiagram())+table(['Word','Field','How to read it'],header)+
            p('In word 1, type 1 carries samples and type 4 carries context. Bit 27 marks the class ID. For signal context, bit 24 selects the timestamp mode. Read bits 19 through 16 as a counter that wraps after 15.'));
        if(tx){
            out+=section('What comes out of word',p('In the `sequence` test, 0x4960001B starts the context packet and 0x18600107 starts the data packet. The low 16 bits count all words, including the prologue.')+
                table(['Packet','Words','Body'],[['Context','27','Words 8–27 describe the stream.'],['Data','263','Words 8–263 each carry one signed 16-bit pair. For I = 1 and Q = −1 the word is 0x0001FFFF.']])+
                p('Before UDP framing, a data packet occupies 1,052 bytes. At 1 MHz the 256 pairs span 256 µs, so the next contiguous packet starts 256,000,000 ps later. Data and context packets have separate counters that wrap after 15.'));
        } else {
            out+=section('One packet, one I/Q pair',p('These are the accepted words in the AXI-Lite `send` test, in hexadecimal. To feed this packet to the receiver, set its stream ID to 7 and use 16-bit components.')+
                table(['Word','Hex','Meaning'],examples)+p('Each half of the payload word is a signed 16-bit integer. The low half, 0xFFFF, represents Q = −1. If the receiver pauses on word 3, the same value stays on the bus until the transfer completes.'));
        }
        if(core||rx||tx){
            out+=section('How context describes the samples',p('The receiver gets the sample width from signal context for the same stream. Send a new context packet before changing widths. The values below come from the `context` test in `difi_tx` (DIFI 1.3.0, Table 4-13).')+
                table(['Word','Field','Interpretation'],context)+
                p('For sample rate, combine words 20 and 21 as an unsigned 64-bit integer and divide by 2²⁰. For example, 0x000000F4 24000000 represents 1 MHz.'));
        }
        if(core||rx){
            const prefix=core?'rx_':'';
            out+=section('When to keep a received packet',p('Accept I/Q pairs with `iq_ready`. For non-data packets, use `meta_ready` to drain the body stream. The prologue fields have separate outputs. A pulse on `'+prefix+'context_valid` marks a context update. If the format or final word fails validation, the previous width stays active.')+
                p('Samples can arrive before validation finishes. Keep them in a buffer until `'+prefix+'packet_ok`. If the receiver reports `'+prefix+'packet_error`, discard the buffered samples. A pulse on `'+prefix+'sequence_gap` tells you that the four-bit count skipped a value. A wrap from 15 to 0 is normal.'));
        }
        if(!tx)out+=section('Packet classes',table(['Code','Body','Use'],classes)+
            p('DIFI 1.3.0, Tables 4-1 and 4-2 define which classes go together. A valid header alone does not verify the body or implement a control exchange. See §§4.2–4.4 for the body formats.'));
    }
    if(core||rx){
        out+=section('Follow the last sample through a stall',
            p('In `packet_boundary`, the receiver gets (1, −1) at second 11 and (2, −2) at second 22. What happens if `iq_ready` stays low when the first pair arrives?')+
            table(['Event','Receiver state'],[
                ['First pair pending','I = 1, Q = −1. The last flag stays high and the seconds field stays at 11.'],
                ['Next header arrives','The input can buffer one header word. Stop advancing the source when ready goes low.'],
                ['Consumer resumes','Accept the first pair once. The second pair belongs to second 22.']
            ])+p('The `recovery` test in `difi_rx` sends a bad OUI in one packet and the wrong stream ID in another. The receiver must still decode the next valid packet.'));
    }
    if(core||rx||id==='difi_pack'||id==='difi_framer'){
        out+=section('Packing across word boundaries',p('N pairs with B bits per component occupy 2NB bits. They fill W = ⌈2NB / 32⌉ payload words, leaving 32W − 2NB bits for padding. Including the header, the packet contains 7 + W words.')+
            p('The `signed_loopback` test in `difi_core` sends (−2048, 2047), (−1, 1), (2, −3) and (0, 7). At 12 bits per component, the four pairs fill three words exactly. Read I first, then Q.')+
            table(['Payload word','Hex','Bits from left to right'],packed)+
            p('Basic data (information class 0, packet class 0) requires a whole number of words with no padding. Information class 3, packet class 0 allows padding. For example, one 12-bit pair (−1, 2) occupies 24 bits. With 8 pad bits the payload is 0xFFF00200 and word 3 is 0x406A621E. See DIFI 1.3.0, Tables 4-8 through 4-10.'));
    }
    if(id==='difi_axil')out+=section('Reproduce the packet above',p('The descriptor below uses UTC with picosecond timestamps. Each write must complete before you issue the next one.')+
        table(['Byte address','Write value','Meaning'],[[0,'0x00012000','Basic data'],[4,8,'Total words'],[8,7,'Stream ID'],[12,20,'Seconds'],[16,0,'Fraction high'],[20,3,'Fraction low'],[24,'0x1234FFFF','One pair'],[28,1,'Start']]));
    return out;
}

// Equations describe the operation. Examples state when a result is ideal or scaled.
const algorithms = {
    cic_decimate4: [
        String.raw`H(z)=(1+z^{-1}+z^{-2}+z^{-3})^4`,
        "Four integrators run at the input rate. Every fourth sample enters a chain of four combs. The equation describes the response before the hardware drops low bits.",
        "With 64 at clock 0 followed by zeros, out_dv is high at clock 20. The output reads 2 at clock 21 and 5 at clock 25."
    ],
    cic_interpolate4: [
        String.raw`H(z)=(1+z^{-1}+z^{-2}+z^{-3})^4`,
        "Four combs advance on each input strobe. The first integrator receives zero on the other three clocks.",
        "An impulse of 64 at clock 0 produces a peak of 2816 at clock 26. The response is symmetric around that peak."
    ],
    hilbert_11: [
        String.raw`h[10-k]=-h[k]`,
        "The coefficients are antisymmetric about the center tap. The middle coefficient is zero, so the filter needs only three distinct nonzero coefficient magnitudes.",
        "For a single input of 256, the first two nonzero outputs are −32 and −54 at clocks 2 and 4. The last two have opposite signs in reverse order."
    ],
    lms_equalizer: [
        String.raw`e[n]=y[n]-d[n-20]`,
        "During adaptation the equalizer subtracts the delayed target from the filtered output. This sign convention matters when you compare the error with a reference model.",
        "With xin held at zero, a target of 16 at clock 0 gives an error of −16 at clock 20."
    ],
    fft64_stream: [
        String.raw`X[k]=\sum_{n=0}^{63}x[n]\,e^{-j2\pi kn/64}`,
        "Two radix-8 passes compute the transform. The equation gives the unscaled DFT. The hardware scales intermediate results and rounds or truncates them to finite widths.",
        "For a real impulse of 1024 with shift set to zero, the first bin reads 127 + 0j. The fixed scaling makes this different from the unscaled DFT."
    ],
    pid_wishbone: [
        String.raw`e_n=r_n-y_n;I_n=I_{n-1}+K_i e_n;D_n=K_d(e_n-e_{n-1});u_n=I_n+K_p e_n+D_n`,
        "One multiplier computes the terms on successive clocks. The register interface uses 32-bit words with signed 16-bit gains and measurements.",
        "With proportional gain 2 and both other gains at zero, a setpoint of 15 and a measurement of 10 give a control value of 10."
    ],

    multiplier: [
        String.raw`(a+jb)(c+jd);{}=(ac-bd)+j(ad+bc)`,
        'Multiplication by j rotates a complex signal through 90°. The original imaginary component becomes the negative real component.',
        'Multiplying 0.25 + 0.5j by j rotates it a quarter turn to −0.5 + 0.25j. The input format must be able to represent +1.'
    ],
    quantize: [
        String.raw`\mathrm{raw}_{\mathrm{out}}=\operatorname{round}\!\left(\mathrm{raw}_{\mathrm{in}}\cdot 2^{F_{\mathrm{out}}-F_{\mathrm{in}}}\right)`,
        'Fin and Fout count fractional bits. For each component, Flow rounds the result before checking for overflow.',
        'With two fractional bits, raw 7 represents 1.75. Converting to an integer gives 1 with floor rounding or 2 with nearest-even rounding. Now try an input value of 8 with a signed four-bit output. Saturation gives 7, while wrapping gives −8.'
    ],
    abs: [
        String.raw`\lvert I+jQ\rvert=\sqrt{I^2+Q^2}`,
        'The complex magnitude is rounded down to the input resolution. A real signal needs only a sign check.',
        'For integer components (2, 3), the magnitude is √13 ≈ 3.606 and the output is 3. With two fractional bits the output is 3.5.'
    ],
    accumulator: [
        String.raw`s[n+1]=(s[n]+x[n])\bmod 2^W`,
        'W is the register width. The output shows the stored state before the current input is added.',
        'An unsigned four-bit accumulator can hold at most 15. Starting from zero, the inputs 12 and 5 produce a sum of 17, which wraps to 1. On the next clock you’ll see 1 before the block adds the next sample.'
    ],
    bitConcat: [
        String.raw`\mathrm{word}=\mathrm{high}\cdot 2^L+\mathrm{low}`,
        'L is the width of the low field. With two inputs, din_0 supplies the most significant bits.',
        'Joining four-bit 0xA with eight-bit 0x35 gives 0xA35. Bits 11 through 8 still hold 0xA.'
    ],
    bitSlice: [
        String.raw`\mathrm{width}=\mathrm{hi}-\mathrm{lo}+1`,
        'The selected fields include both endpoints. Bit zero is the least significant bit.',
        'For a 32-bit DIFI header 0x18600008, select bits 31 through 28 to read packet type 1. Select bits 15 through 0 to read the length of 8 words.'
    ],
    reciprocal_newton: [
        String.raw`x_{k+1}=x_k(2-b\,x_k)`,
        'The ROM supplies an estimate x₀ of 1/b. Multiply it by b to see how close the product is to 1. The correction is x₀ times the remaining error. In exact arithmetic, 1 − b xₖ₊₁ = (1 − b xₖ)². Rounding limits how far the error can fall.',
        'With 11 fractional bits, raw 3072 represents 1.5. How close does one Newton step get to the exact reciprocal, 2/3? The table follows this input through the bundled circuit. The `reciprocal_newton` test covers every normalized input.'
    ],
    nco_complex: [
        String.raw`p[n+1]=(p[n]+\mathrm{tuning})\bmod 2^{32}`,
        'A full turn takes 2³² phase counts. Adding `phase_offset` rotates the output without changing its frequency.',
        'For a 250 kHz tone at 1 MHz, use `tuning` = 0x40000000. Each sample advances a quarter turn, giving the sequence 1, j, −1, −j from zero phase. With `phase_offset` = 0x40000000, the sequence starts at j.'
    ],
    phase_to_complex: [
        String.raw`\theta=\frac{2\pi\,\mathrm{phase}}{2^{32}};y\approx\cos\theta+j\sin\theta`,
        'The address selects a point in a quarter-wave table. The quadrant determines which addresses to reflect and which components to negate.',
        'A constant `phase` of 0x80000000 represents π radians. The output stays near −1 + 0j.'
    ],
    nco_address: [
        String.raw`q=\mathrm{phase}[31{:}30];a=\mathrm{phase}[29{:}22];\mathrm{reflected}=256-a`,
        'The default 10-bit address divides the cycle into four quadrants of 256 steps. Reflection includes address 256 so the table can represent the peak.',
        'At 22.5° (0x10000000), the decoder selects address 64 for sine and 192 for cosine. Both signs are positive in this quadrant.'
    ],
    dds_synthesizer: [
        String.raw`f_{\mathrm{out}}=\frac{\mathrm{ftw}\cdot f_{\mathrm{clk}}}{2^{32}}`,
        'The accumulator preserves all 32 bits. Its upper 14 bits select the phase used for the sine lookup.',
        'With `ftw` = 536870912 and zero offset, the phase advances by 2048 of 16384 positions per clock. That gives one cycle every eight clocks. Each `ampl` sample corresponds to `phase_out` two clocks earlier.'
    ],
    quadrature_oscillator: [
        String.raw`c^{\prime}=Cc-Ss;s^{\prime}=Sc+Cs`,
        'C and S are the cosine and sine of one angular step. Each rotation starts from the previous pair, so finite precision can affect later samples.',
        'The bundled oscillator takes 100 enabled clocks per turn. To hold the vector near 90°, start on the positive real axis and lower `en` after 25 updates.'
    ],
    waveform_generator: [
        String.raw`p[n+1]=(p[n]+\mathrm{phase\_inc})\bmod 2^{32}`,
        'All waveforms share the phase accumulator p. Its top 12 bits select one of 4096 positions.',
        'With `phase_inc` = 0x20000000, the address advances by 512 on each enabled clock and wraps after eight updates. Look for the square wave to change state near each sine zero crossing.'
    ],
    fir_filter: [
        String.raw`y[n]=\sum_k h[k]\,x[n-k]`,
        'Each coefficient weights a delayed copy of the input. With real coefficients the same sum applies separately to I and Q.',
        'For an impulse of 0.5 + 0.25j followed by zeros, the default taps (0.25, 0.5, 0.25) give a symmetric response. After the pipeline delay, the first and last samples are 0.125 + 0.0625j. The center sample is twice that value.'
    ],
    boxcar_moving_sum: [
        String.raw`y[n]=y[n-1]+x[n]-x[n-8]`,
        'Each clock adds the newest sample and subtracts the one leaving the window. Divide the sum by eight if you want the average.',
        'A single 3 followed by zeros keeps the sum at 3 for eight windows. The sum drops to zero as soon as that sample leaves the window.'
    ],
    cic_decimator: [
        String.raw`H(z)=(1+z^{-1}+\cdots+z^{-7})^3`,
        'At the input rate, the filter behaves like three eight-sample moving sums in series, giving a DC gain of 8³ = 512. The decimator keeps every eighth output.',
        'With a steady 1 on `x`, each valid output is 512 once the filter fills. At an input rate of 8 MHz, that happens a million times per second.'
    ],
    halfband_filter: [
        String.raw`y[n]=h[15]\,x[n-15];{}+\sum_{k=0}^{14} h[k]\,(x[n-k]+x[n-30+k])`,
        'The 31 coefficients are symmetric. Alternate taps on either side of the center vanish, so only the nonzero pairs need products.',
        'An impulse of 0.5 gives a center sample near 0.25 because the center coefficient is about 0.5. The samples two places either side of center should both be near zero.'
    ],
    iir_average: [
        String.raw`s^{\prime}=s+\left\lfloor\frac{16x-s}{16}\right\rfloor`,
        'The integer state s keeps four extra fractional bits. Divide it by 16 to read the average in input units.',
        'Start at zero and hold `x` at 16. The first two state updates give 16 and 31, representing averages of 1 and 1.9375.'
    ],
    lowpass_iir: [
        String.raw`f_{\mathrm{sample}}=\frac{f_{\mathrm{clk}}}{8}`,
        'The shared datapath processes a sample over eight clocks. A cutoff word selects the active first-order sections and their coefficients.',
        'At 80 MHz, eight clocks per sample gives 10 million samples per second. The `lowpass_iir` test loads 0xA00 with a pulse on `ef`. Watch how long the output takes to settle when `di` changes from 8000 to −4000.'
    ],
    programmable_fir: [
        String.raw`y[n]=\sum_{i=0}^3 k_i\,x[n-i]`,
        'The parallel multipliers operate on the enabled sample history. Keep the coefficients fixed for this example.',
        'The taps (1, −1, 0, 0) subtract the previous sample from the current one. With an empty filter, inputs 3, 8 and 6 give valid outputs 3, 5 and −2.'
    ],
    serial_fir: [
        String.raw`y[n]=\sum_{i=0}^7 k_i\,x[n-i]`,
        'One multiplier accumulates the eight products over a nine-clock frame. At 90 MHz the input sample rate is 10 MHz.',
        'With the first two taps set to 1 and the rest at zero, each output sums two consecutive samples. Inputs 2, 5 and 0 on successive frame starts give 2, 7 and 5 one frame later.'
    ],
    da_fir: [
        String.raw`y[n]=3x[n]-5x[n-1];{}+7x[n-2]+11x[n-3]`,
        'Each bit plane selects a precomputed coefficient sum. Shift the sums by their bit positions and subtract the sign plane contribution.',
        'Apply a raw 2 followed by zeros. After the register delay the four outputs are 6, −10, 14 and 22.'
    ],
    lms_filter: [
        String.raw`y=\sum_k w_k x_k;e=d-y;\Delta w_k=\mu\,e\,x_k`,
        'Here xₖ is a delayed input and μ = 2⁻² for the bundled filter. A positive error increases a weight when its input is positive.',
        'With zero weights, the first error equals the target `d`. For a target of 0.25 and a single active tap input of 0.5, that weight increases by 0.25 × 0.25 × 0.5 = 0.03125.'
    ],
    nlms_filter: [
        String.raw`\Delta w_k\approx\frac{\mu\,e\,x_k}{\varepsilon+\sum_i x_i^2}`,
        'The denominator scales the correction by the energy in the input history. The positive term ε keeps a quiet input from producing a division by zero.',
        'With μ = 0.5, one active sample of 0.5 and error 0.25, the numerator is 0.0625. The energy is 0.25, so the update is slightly below 0.25 before fixed-point approximation.'
    ],
    complex_lms: [
        String.raw`y=\sum_k w_k x_k;e=d-y;\Delta w_k=\mu\,e\,\overline{x_k}`,
        'The conjugate flips the sign of Q for the update. The forward filter multiplies the original complex samples by the weights.',
        'With zero weights and μ = 0.25, an input of 0.5j and a target of 0.25 give a correction of −0.03125j. The negative imaginary sign makes the next contribution positive and real for the same input.'
    ],
    fft_64: [
        String.raw`Y[k]=\frac{1}{64}\sum_{n=0}^{63}x[n]\,e^{-j2\pi kn/64}`,
        'Each of the six stages divides by two. To compare the output with NumPy, use `np.fft.fft(frame) / 64`.',
        'A tone that completes five cycles in 64 samples lands in bin 5. For x[n] = 1024 exp(j2π·5n/64), that bin ideally reads 1024 and all others read zero. Keep `enable` high with zero inputs until the last bin arrives.'
    ],
    cordic_rotator: [
        String.raw`x^{\prime}\approx G(x\cos\theta-y\sin\theta);y^{\prime}\approx G(x\sin\theta+y\cos\theta)`,
        'The bundled 20-stage rotator includes a factor of one half, giving G ≈ 0.8234. The angle unit is π / 2²³ radians.',
        'Set x = 20000, y = 0 and angle = 4194304 for 90°. After the pipeline delay expect x_out near 0 and y_out near 16468.'
    ],
    cordic_sincos: [
        String.raw`x_{\mathrm{out}}\approx Kx\cos z;y_{\mathrm{out}}\approx Kx\sin z;y=0`,
        'K ≈ 1.64676 is the gain from the shift-and-add rotations. The example scales both coordinates and the angle in radians by 2²⁰.',
        'With x = 524288 and y = z = 0, the output in real units is about (0.82338, 0). Dividing both components by K recovers the original amplitude.'
    ],
    bcd_converter: [String.raw`x=100h+10t+u`,'Each output nibble encodes one decimal digit.','Decimal 205 becomes 0x205. The middle nibble preserves the zero in the tens place.'],
    booth_multiplier: [String.raw`P=M\sum_i d_i\,4^i`,'Radix-4 Booth recoding uses digits from −2 to 2. Each partial product advances by two bits.','For multiplier 7, use 7 = 2 × 4 − 1. With multiplicand 3 the product is 24 − 3 = 21.'],
    csd_multiplier: [String.raw`y=(-64+16+4-1)\,x`,'Each power of two becomes a shift. The signs select addition or subtraction.','For x = 3, the partial products give −192 + 48 + 12 − 3 = −135.'],
    carry_save_adder: [String.raw`\mathrm{total}=\mathrm{sum\_word}+\mathrm{carry\_word}`,'Each stage keeps the carry separate. The carry word already includes the shift to its correct bit position.','Apply 1, 2, 3, 4 and 5. Add the two output words directly to recover 15.'],
    divider_restoring: [String.raw`\mathrm{dividend}=\mathrm{divisor}\times\mathrm{quotient}+\mathrm{remainder}`,'For a positive divisor the remainder is at least zero and strictly smaller than the divisor. A negative trial subtraction restores the previous partial remainder.','For 17 divided by 5 the quotient is 3. Check the remainder by subtracting 5 × 3 from 17 to get 2.'],
    integer_sqrt: [String.raw`\mathrm{root}^2\le x<(\mathrm{root}+1)^2`,'The remainder is x − root². A perfect square gives zero remainder.','For x = 20 the adjacent squares are 16 and 25. Read root = 4 and remainder = 4.']
};
export function workedExample(id,{section,paragraph:p,table}) {
    const example=algorithms[id];
    if(!example) return '';
    const [equation,explanation,exampleText]=example;
    const steps=id==='reciprocal_newton'?table(['Stage','Calculation','Result'],[
        ['Normalize','3072 / 2¹¹','1.5'],
        ['ROM address','Bits 10 through 5 of 0xC00','32'],
        ['Initial estimate','340 / 512','0.6640625'],
        ['Correction factor','2 − 1.5 × 0.6640625','1.00390625'],
        ['Newton step','0.6640625 × 1.00390625','0.666656494140625'],
        ['Round half up','0.666656494140625 × 16384 = 10922.5','Raw y = 10923'],
        ['Decode','10923 / 16384','0.66668701171875']
    ]):'';
    // Typeset at build time so both readers work offline. Allow breaks between expressions.
    const math=equation.split(';').map(tex => katex.renderToString(tex, {
        output:'mathml', displayMode:true, throwOnError:true,
    })).join('');
    return section('Algorithm','<div class="ref-equation">'+math+'</div>'+p(explanation))+
        section('Worked example',p(exampleText)+steps);
}
