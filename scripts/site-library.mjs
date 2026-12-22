// node --experimental-strip-types scripts/site-library.mjs [--check]
import {packetReference,workedExample,mathBlock} from './reference-examples.mjs';
import {readFileSync,writeFileSync,readdirSync,existsSync} from 'node:fs';
import assert from 'node:assert/strict';
import {isDiscoverableBlock,isStandardModule,moduleFolders} from '../flow-hdl/src/lib/LibraryOrganization.ts';
import {Module} from '../flow-hdl/src/containers/Module.ts';
import {blockPicture} from './block-picture.mjs';
const root=new URL('../',import.meta.url);
const read=file=>readFileSync(new URL(file,root),'utf8');
const contracts=JSON.parse(read('schemas/block-contracts.v1.json')).blocks;
const catalog=new Map();
const modules=new Map();
const source=read('flow-hdl/src/hooks/controls/BlockHooks.ts');
for(const [,name] of source.matchAll(/addBlock\((\w+), true\)/g)){
    const path=new URL('flow-hdl/src/containers/'+name+'.ts',root);
    const defs=await import(existsSync(path)?path:'../flow-hdl/src/containers/SignalRouting.ts');
    const block=new defs[name]();
    if(isDiscoverableBlock(block.id)) catalog.set(block.id,block);
}

const aliases={stop_counter:'Stop Counter',rollover_counter:'Rollover Counter',inPort:'Input Port',outPort:'Output Port',mux2:'2-to-1 Multiplexer',muxN:'N-to-1 Multiplexer',demux2:'1-to-2 Demultiplexer',cic_decimate4:"CIC decimator ×4",cic_interpolate4:"CIC interpolator ×4",hilbert_11:"11-tap Hilbert transformer",lms_equalizer:"Five-tap LMS equalizer",fft64_stream:"Streaming FFT-64",pid_wishbone:"Wishbone PID controller",difi_core:'DIFI duplex core',difi_rx:'DIFI receiver',difi_framer:'DIFI framer',difi_pack:'DIFI I/Q packer',difi_time:'DIFI timebase',difi_axil:'DIFI AXI-Lite transmitter',difi_tx:'DIFI transmitter',nco_complex:'NCO · tuning word to complex',phase_to_complex:'Phase → complex',nco_address:'Phase address decoder'};
for(const directory of moduleFolders){
    const folder='flow-hdl/public/'+directory+'/';
    for(const file of readdirSync(new URL(folder,root)).filter(f=>f.endsWith('.json'))){
        const config=JSON.parse(read(folder+file));
        modules.set(config.id,config);
        if(isStandardModule(config.id)) catalog.set(config.id,new Module(config));
    }
}
const guide={
'Ports and constants':{
inPort:['Brings a signal into the design.','The port name identifies the input in a Python testbench. For an input named `x`, element n of `inputs["x"]` supplies the sample for clock n.'],
outPort:['Exposes a signal outside the design.','The port name identifies the output in a simulation recording. For an output named `y`, `run["y"]` contains the samples of the connected signal.'],
constant:['Supplies the same value every clock.','The output is independent of the clock and of other signals in the graph. The output type determines the representation of the constant.'],
ground:['Drives a signal to zero.','The output remains zero for every clock. A Ground block connected to an active-high reset keeps the reset inactive.'],
terminate:['Ends a signal path without adding an output.','A terminated signal has no corresponding output port in the generated module.']},
'Arithmetic and precision':{
adder:['Adds two signals.','For two unsigned 8-bit inputs, the maximum sum is 510. A 9-bit unsigned output represents the full range.'],
subtractor:['Subtracts the second input from the first.','For a control loop, put the target on din_0 and the measured value on din_1. A positive error means the measurement is below target.'],
multiplier:['Multiplies two signals.','To shift a signal in frequency, multiply each complex sample by the corresponding sample from a complex oscillator.'],
gain:['Multiplies a signal by a fixed integer.','With Gain set to 3, an input of 4 gives 12.'],
negate:['Changes the sign of a value.','A signed input of −3 becomes 3. On a complex wire, both components change sign.'],
abs:['Returns absolute value or complex magnitude.','The complex input 3 + 4j has magnitude 5. The output is unsigned.'],
quantize:['Converts a signal to a chosen fixed-point format.','An output with F fractional bits has a step size of 2⁻ᶠ. The overflow mode determines the result when a rounded value exceeds the output range.']},
'Registers and feedback':{
delay:['Stores samples for a chosen number of clocks.','For a delay of D enabled clocks, the output at clock n is the input at clock n − D. The output holds the initial value for the first D enabled clocks.'],
accumulator:['Adds each new sample to a running sum.','If the sum starts at zero, adding 12 followed by 5 brings it to 17. A four-bit unsigned register wraps to 1.']},
'Bits and logic':{
bitShiftLeft:['Moves bits toward the most significant end.','A left shift of two bits multiplies by four if the result fits. For example, 3 becomes 12.'],
bitShiftRight:['Moves bits toward the least significant end.','For signed data, an arithmetic right shift copies the sign bit into the vacated positions.'],
bitConcat:['Joins several bit fields into one word.','The field on din_0 occupies the high end of the word. Successive inputs occupy lower bit positions.'],
bitSlice:['Extracts an inclusive range of bits.','The output contains bits `hi` through `lo`, inclusive. Bit `lo` becomes bit 0 of the output.'],
bitRotate:['Wraps bits from one end of a word to the other.','Rotating 10000001 left by one bit gives 00000011 because the leftmost bit wraps around.'],
logicalAnd:['Keeps bits set in both inputs.','A mask of 00001111 keeps the low four bits of a byte and clears the rest.'],
logicalOr:['Sets a bit if either input has it set.','A mask of 1 sets the low bit without changing any other bit.'],
logicalXor:['Marks bits that differ between inputs.','The bit at position k is 1 if the input bits at position k differ.'],
logicalNot:['Inverts every bit of a word.','On a one-bit wire, this turns an active-low control into an active-high control.'],
compare:['Tests a numeric relation and returns one bit.','With gt selected, the output goes high when the sample on din_0 exceeds the threshold on din_1.']},
'Routing and complex signals':{
realImagToComplex:['Combines real and imaginary components into one complex wire.','Real carries I and Imag carries Q. Both components need the same width and binary point.'],
complexToRealImag:['Splits a complex wire into two real signals.','The Real output carries the in-phase component. The Imag output carries the quadrature component. Both retain the input binary point.'],
lanePack:['Groups parallel samples on one wire.','Lane numbering begins with the samples on `din_0`. The samples on `din_1` follow in their original order.'],
laneUnpack:['Separates parallel samples into lane groups.','The first output contains the lowest numbered lanes. Each subsequent output contains the next group in the original lane order.'],
mux2:['Selects one of two inputs.','A high sel selects din_0. A low sel selects din_1.'],
muxN:['Selects a data input by index.','The value of sel is the input number, starting at 0 for din_0.'],
demux2:['Routes one input to one of two outputs.','A sel value of 0 sends the input to dout_0, while 1 sends it to dout_1. The unused output reads zero.'],
multiportSwitch:['Switches between several sources using an unsigned index.','The selector is the zero-based index of the data port connected to the output.']},
'Counters':{
stop_counter:['Count up to a specified value and hold the result.','The Stop Counter increments on each enabled rising edge until `count` reaches the terminal count. At that edge, `terminal` goes high. The count remains at the limit until a synchronous reset.'],
rollover_counter:['Count repeatedly from zero through a specified value.','The Rollover Counter asserts `terminal` when `count` reaches the limit. The next enabled edge clears the count. For a limit of L and continuous enable, the period is L + 1 clocks.']},
'Memory':{
rom:['Reads a constant table on a clock edge.','Address 0 selects the first word in the initialization list. The unsigned address must be wide enough to reach the last word.'],
ram:['Reads and writes through one address port.','A write takes one clock with Write enable high. Address selects which word in the memory receives Write data.'],
simpleDualRAM:['Writes one address while reading another.','When `we` is high, the memory writes din_1 at address din_0. The read address on din_2 is independent.'],
dualRAM:['Adds readback at the write address to an independent read port.','One output reads back the write address while the other reads an independent address. Each has its own policy for a read during a write.'],
trueDualRAM:['Provides two read/write ports on a shared clock.','Each port has its own address and write controls. Avoid writing the same address from both ports on the same clock.']},
'Packet framing':{
difi_core:['Send and receive DIFI packets on independent 32-bit interfaces.', 'For signed I/Q, tx_pairs gives the pair count and tx_bits gives the width of each component. A tx_pairs value of zero selects a prepacked payload.'],
difi_rx:['Recover signed I/Q and forward metadata for one stream.', 'The receiver uses 16-bit components until a signal context packet for stream_id sets bit_depth. Your sample consumer controls iq_ready independently of the metadata consumer’s meta_ready.'],
difi_framer:['Add a seven-word header to a variable-length packet.', 'A one-clock start pulse while idle captures the class codes and timestamp. The length in packet_words includes the header. The framer raises `invalid` if it rejects the descriptor. Hold body_word with body_valid high until body_ready accepts it.'],
difi_pack:['Pack signed samples into network-order payload words.', 'Each component takes 4 to 16 bits, as set by bit_depth. Mark the final pair with iq_last so the packer can pad the last word.'],
difi_time:['Track sample count or picoseconds without accumulating rounding error.', 'For a sample rate of rate_hz, divide 10¹² by rate_hz. The integer quotient goes in period_ps and the leftover part goes in remainder. After one load pulse, pulse advance once per sample.'],
difi_axil:['Program a DIFI transmitter with 32-bit AXI4-Lite writes.', 'The descriptor occupies byte offsets 0 through 20. Offset 24 accepts body words, and a write of 1 to offset 28 starts transmission.'],
difi_tx:['Encodes DIFI Basic Data Plane context and 16-bit I/Q packets.','A one-clock pulse on start while idle selects the packet to send. A high context_packet selects context and a low value selects 256 I/Q pairs. Keep each pair on the bus with iq_valid high until iq_ready accepts it.']},
'Oscillators and phase':{
nco_complex:['Generates a complex sinusoid from a tuning word.','The phase of sample n is the sum of the accumulator value and `phase_offset` at clock n. The increment on `tuning` first affects sample n + 1.'],
phase_to_complex:['Converts a phase word into a complex sample.','To rotate a signal by a fixed angle, hold phase constant and multiply the signal by y.'],
nco_address:['Decodes a phase into quarter-wave lookup addresses and signs.','The quadrant of phase determines which way to read the tables. Use sin_addr and cos_addr for the lookups and the sign bits to restore the full waveform.'],

quadrature_oscillator:['Generates sine and cosine together by recursive rotation.','The oscillator advances while en is high. A low en holds both outputs at their current values.'],
},
'Filters and sample rates':{
fir_filter:['Applies a configurable finite impulse response filter.','For a unit impulse at `x`, the samples at `y` are the filter coefficients in tap order, beginning after the pipeline delay.'],
boxcar_moving_sum:['Sums the latest eight samples.','With a steady input of 1, the sum rises to 8 as the window fills.'],
cic_decimator:['Reduces the sample rate by eight using integrators and comb filters.','The filter takes a sample on x every clock. A high valid marks a new sample on y.'],
halfband_filter:['Filters a signal with a symmetric 31-tap halfband response.','For decimation by two, filter the full-rate stream at x before taking every other sample from y.'],
iir_average:['Smooths a signal with an exponential average.','With the default weighting, each update moves y about one sixteenth of the remaining distance to x.'],
lowpass_iir:['Filters samples with a programmable low-pass response.','A pulse on `ef` loads the cutoff word from `freq`. Each sample on `di` must stay in place for the full eight-clock frame.'],
programmable_fir:['Filters data using four parallel coefficient inputs.','Each enabled clock accepts a sample on data_in with coefficients k0 through k3. A high valid_out marks the result on data_out.'],
serial_fir:['Shares one multiplier across eight filter taps.','A pulse on `clken` starts a nine-clock frame. The value of `data_in` must remain constant throughout the frame. The `valid` output marks the filtered sample.'],
},
'Adaptive filters':{
lms_filter:['Adjusts filter weights using the least mean squares algorithm.','The error signal `e` is the difference between the desired response `d` and the filter output `y`. Each enabled update uses this error to adjust the tap weights.'],
nlms_filter:['Scales each weight update by the input energy.','For the same error, increasing the input power reduces the effective step size. The regularization term limits the step size at low input power.'],
complex_lms:['Learns a complex response from paired I and Q samples.','On each enabled clock, x_re and x_im carry one complex sample. The complex error is the difference between the reference (`d_re`, `d_im`) and the filter output.']},
'Transforms and rotation':{
fft_64:['Computes a streaming FFT or inverse FFT of 4 to 4096 points.','The first enabled sample of a frame coincides with `sync`. When `valid` is high, `index` identifies the output position of the complex pair (`y_re`, `y_im`).'],
cordic_rotator:['Rotates a two-dimensional vector with shift-and-add stages.','The angle input uses 2²³ counts per π radians. The rotation also scales the vector on x and y, so allow for gain at x_out and y_out.'],
cordic_sincos:['Calculates scaled sine and cosine by rotating a vector.','For a vector of amplitude x starting on the real axis, set y to zero. For a rotation through angle z, divide x_out and y_out by about 1.647 to recover the scaled cosine and sine.']},
'Fixed streaming modules':{
cic_decimate4:["Reduces the sample rate by a factor of four.","The decimator accepts one signed byte per clock. The comb output changes one clock after `out_dv`. A one-clock delay on the strobe aligns it with `data_out`."],
cic_interpolate4:["Produces four output samples for each input sample.","A high `in_dv` marks the first clock of each four-clock input interval. The interpolator accepts `data_in` on this clock and produces one output per clock at the higher rate."],
hilbert_11:["Computes the quadrature component of a real signal.","The filter uses the upper byte of filter_in. To form an analytic signal, align the real path with the center of the impulse response."],
lms_equalizer:["Adapts a five-tap filter to a training signal.","Apply the received samples to xin and the desired response to dxin. Raising adapt_en feeds the signed error back to the taps."],
fft64_stream:["Computes a forward 64-point transform of signed complex samples.","The first of 64 complex samples on `dr` and `di` follows `start` by one enabled clock. Bin 0 appears one enabled clock after `rdy`. Only clocks with `ed` high count toward either interval."],
pid_wishbone:["Calculates a control value on each measurement write.","Byte offsets 0 through 8 hold the gains in successive 32-bit registers. Offset 12 holds the setpoint. A write to offset 16 supplies the measurement and starts a controller update."],
},
'Integer and fixed-point math':{
bcd_converter:['Converts an unsigned byte to three binary-coded decimal digits.','An input of 123 gives the packed word 0x123, with one decimal digit per four-bit field.'],
booth_multiplier:['Forms a product using radix-4 Booth encoding.','The product output holds the full result for the pair on multiplier and multiplicand.'],
csd_multiplier:['Multiplies by −45 using shifts and additions.','With x = 2, the shifts and additions give y = −90.'],
carry_save_adder:['Adds five operands using carry-save stages.','The total output gives the sum of a0 through a4. To see the intermediate representation, compare sum_word with carry_word.'],
divider_restoring:['Divides unsigned integers and returns the remainder.','With dividend = 17 and divisor = 5, quotient is 3 and remainder is 2.'],
integer_sqrt:['Finds the integer square root and remainder.','For x = 20, the largest square that fits is 4². That gives root = 4 and remainder = 4.'],
reciprocal_newton:['Approximates a reciprocal using a lookup table and a Newton step.','The lookup table expects a normalized input in the range 1 ≤ b < 2. The result on y has 14 fractional bits.']}
};

const acronyms=new Set(['fir','cic','iir','da','lms','nlms','fft','cordic','bcd','csd','dds','nco','ram','rom','difi','axi']);
const display=id=>id.replaceAll('_',' ').split(' ').map(word=>acronyms.has(word.toLowerCase())?word.toUpperCase():word).join(' ');
const html=s=>String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
const names=ports=>ports.map(p=>p.name).join(', ');
const difi = {
    difi_core: [
        ['Loopback example', 'The `signed_loopback` test in `difi_core` needs no network connection. With `loopback` high, the transmitter sends a context packet announcing 12-bit samples, followed by four I/Q pairs. Keep `loopback` high until both paths drain.'],
        ['Received sample values', 'In Results, find the first clock where `rx_iq_valid` and `iq_ready` are both high. The first pair is −2048 on `rx_i_sample` and 2047 on `rx_q_sample`. The next pair (−1, 1) spans two words on the bus, yet both components arrive together.'],
        ['External packet interface', 'With `loopback` low, the network interface takes outgoing words from `tx_word` and supplies incoming words on `rx_word`. The receiver expects `rx_stream_id` to match the sender.'],
        ['Export AXI', 'In the standalone core, Export AXI sits beside Show HDL. Choose TX or RX for one direction, or duplex for both. For AXI4-Lite control, the subsystem ZIP includes a register map and a Python driver.'],
        ['Throughput', 'The AXI transmitter buffers up to 1,024 signed 16-bit pairs until TLAST. It pauses input while sending the frame. Even with a wider bus, the core processes one 32-bit word per clock. Check TREADY in the clock domain of each interface.']
    ],
    difi_rx: [
        ['Packet input', 'The first byte of the DIFI header goes in bits 31 to 24. For I/Q output alone, tie `meta_ready` high so metadata can drain.'],
        ['Sample timing', 'With 16-bit components and no stalls, the first pair transfers two clocks after its payload word arrives. Subsequent pairs can arrive on consecutive clocks. Narrower samples can take several clocks to unpack.'],
        ['Backpressure', 'The `line_rate` test sends consecutive packets. Compare its `word_ready` trace with `backpressure`, where the consumer pauses.']
    ],
    difi_tx: [
        ['Context packets', 'With `word_ready` high, pulse `start` for one clock while `context_packet` is high. After `busy` clears, the transmitter accepts data with the same stream ID.'],
        ['Sample packing', 'In the `iq_stream` test, the upper half of each payload word holds I and the lower half holds Q. For a packet length other than 256 pairs, use `difi_core`.']
    ],
    difi_pack: [
        ['Example', 'Two 12-bit pairs take 48 bits. The first word holds a complete pair and the first eight bits of the next I sample. The last word holds the remaining 16 bits followed by 16 zeros. The `widths` test shows how the split changes with sample size. In `stalls`, both the packed word and its pad count stay fixed until the next transfer.']
    ],
    difi_time: [
        ['Example', 'At 3 MHz, each sample adds 333333⅓ ps. With `sample_count` low, use 333333 for `period_ps` and 1000000 for `remainder`. The `drift` test shows why the fraction matters. After three advances the timestamp has moved by exactly 1000000 ps.']
    ],
    difi_framer: [
        ['Example', 'Three payload words plus the seven-word header give `packet_words` = 10. Basic data uses zero for both class codes. For a UTC timestamp in picoseconds, use `tsi` = 1 and `tsf` = 2. The `packet_classes` test shows which combinations the framer accepts.']
    ],
    difi_axil: [
        ['Send a packet', 'The `send` test uses aligned 32-bit writes with all byte strobes high. Before each body write, it checks bit 1 of the status register. The duplex AXI subsystem uses a different register map.']
    ]
};
const difiPorts={
    start:'Pulse for one clock with busy low to capture the packet settings.',
    busy:'The transmitter is still sending the current packet.',
    invalid:'The transmitter rejected the descriptor. Check class and length.',
    packet_class:'Packet format. Basic data uses 0 and Basic context uses 1.',
    information_class:'Stream profile. Use 0 for the Basic Data Plane.',
    tsi:'Integer time format. 1 selects UTC, 2 GPS and 3 POSIX.',
    tsf:'Fraction format. 1 counts samples and 2 counts picoseconds.',
    packet_words:'Total length including the seven header words.',
    padding:'Unused low bits in the last payload word.',
    stream_id:'Identifies the stream. Set the receiver to the same value.',
    seconds:'Whole seconds of the timestamp.', utc_seconds:'UTC seconds at the first sample.',
    fraction:'Fractional time in the selected units.', picoseconds:'Fraction of a second in picoseconds.',
    context_packet:'High selects context. Low selects 256 I/Q pairs.',
    word:'32-bit packet word. The first byte is in bits 31 to 24.',
    word_ready:'The packet consumer can accept a word.',
    word_valid:'A packet word is available.', word_last:'Marks the final packet word.',
    body_word:'Payload word after the seven-word header.',body_valid:'A body word is available.',
    body_ready:'The framer can take another body word.',body_last:'Last body word of this packet.',
    i_sample:'Signed in-phase sample.', q_sample:'Signed quadrature sample.',
    iq_valid:'A sample pair is available.', iq_ready:'The sample consumer can accept a pair.',
    iq_last:'Final pair in the packet.', meta_ready:'Accept metadata words. Tie high to discard them.',
    packet_ok:'The receiver accepted this packet.', packet_error:'Discard the current packet.',
    sequence_gap:'The packet counter did not follow the expected sequence.',
    context_valid:'Pulses when a valid signal context updates the receiver.', bit_depth:'Bits per signed component, from 4 to 16.',
    loopback:'High routes TX into RX internally. Change only when both paths are idle.',
    tx_pairs:'Number of I/Q pairs. Use zero for a prepacked body.',tx_bits:'Bits per I or Q sample.',
    tx_i:'Signed in-phase input.',tx_q:'Signed quadrature input.',
    tx_ready:'External consumer can accept a TX word.',rx_ready:'The receiver can take a word.',
    tx_valid:'A TX word is available.',rx_valid:'The source has a packet word.',
    tx_last:'Last outgoing word.',rx_last:'Final incoming word.',
    load:'Load the initial timestamp.',initial_seconds:'Starting integer seconds.',
    initial_fraction:'Starting fraction.',advance:'Pulse once per sample.',
    rate_hz:'Sample rate in Hz.',period_ps:'Whole picoseconds per sample.',
    remainder:'Remainder of 10¹² divided by the sample rate.',
    sample_count:'High counts samples instead of picoseconds.',rollover:'The fraction wrapped into the next second.',
    awaddr:'Write byte address.',awvalid:'Write address available.',awready:'Write address accepted when valid.',
    wdata:'Register value.',wstrb:'Enable all four bytes.',wvalid:'Write data available.',wready:'Slave can take write data.',
    bvalid:'Write response available.',bresp:'Write response code.',bready:'Host accepts the write response.',
    araddr:'Read byte address.',arvalid:'Read address available.',arready:'Slave can take the read address.',
    rvalid:'Read data available.',rdata:'Register contents.',rready:'Host accepts the read response.',rresp:'Read response code.'
};
const offsets = [[0,'Packet class [3:0], information class [12:4], TSI [14:13], TSF [16:15], padding [21:17]'],[4,'Packet length in words, including the header'],[8,'Stream ID'],[12,'Integer seconds'],[16,'Fraction, upper word'],[20,'Fraction, lower word'],[24,'Body word'],[28,'Write 1 to start. Read busy [0], body queued [1] and rejected descriptor [2].']];
const markup = s => html(s).replace(/`([^`]+)`/g,'<code>$1</code>').replace(/\*\*([^*]+)\*\*/g,'<strong>$1</strong>').replace(/\*([^*\n]+)\*/g,'<em>$1</em>');
const table=(head,rows)=>rows.length ? '<div class="ref-table"><table><thead><tr>'+head.map(v=>'<th>'+html(v)+'</th>').join('')+'</tr></thead><tbody>'+rows.map(row=>'<tr>'+row.map(v=>'<td>'+markup(v)+'</td>').join('')+'</tr>').join('')+'</tbody></table></div>' : '';
const section=(title,body)=>body ? '<h2>'+html(title)+'</h2>'+body : '';
const paragraph=s=>s ? '<p>'+markup(s)+'</p>' : '';
const articles=[];

const portMeaning={
    tuning:'Phase increment per clock, in unsigned turns scaled by 2 to the accumulator width.',
    phase_offset:'Phase added to the current accumulator value before conversion.',
    phase_reset:'Synchronous reset of the phase accumulator and output pipeline.',
    phase:'Unsigned phase word. One full turn corresponds to the modulus of the input word.',
    sin_addr:'Quarter-wave ROM address for the sine component.',
    cos_addr:'Quarter-wave ROM address for the cosine component.',
    sin_negative:'Sign of the reconstructed sine. A high value selects negation.',
    cos_negative:'Sign of the reconstructed cosine. A high value selects negation.',
    dr:'Real component of the input sample.',di:'Imaginary component of the input sample.',
    ed:'Clock enable for the transform.',start:'Frame strobe one enabled edge before the first input sample.',
    reset_in:'Transform reset.',shift:'Scaling control for the transform.',
    dor:'Real component of the output bin.',doi:'Imaginary component of the output bin.',
    rdy:'Frame indication one enabled edge before bin 0.',addr:'Output address.',
    ovf1:'Overflow indication for the first pass.',ovf2:'Overflow indication for the second pass.',
    x:'Input sample.',d:'Desired response.',e:'Difference between the desired response and the filter output.',
    data_in:'Input sample.',data_out:'Output sample.',in_dv:'Input sample strobe.',out_dv:'Strobe one clock before the output changes.',
    filter_in:'Real input sample. The filter uses the upper byte.', filter_out:'Quadrature component of the filtered signal.',
    clken:'Start of a serial filter frame.',clk_enable:'Clock enable.',enable:'Clock enable.',en:'Clock enable.',
    valid:'High for a new output sample.',valid_out:'High for a new output sample.',strobe:'Decimation strobe.',
    multiplier:'Multiplier operand.',multiplicand:'Multiplicand operand.',product:'Full-width product of the two operands.',
    b:'Normalized divisor in the interval [1, 2).',dividend:'Unsigned numerator.',divisor:'Unsigned denominator.',
    quotient:'Integer part of the division result.',root:'Largest integer whose square does not exceed the input.',
    xin:'Received sample.',dxin:'Training sample.',adapt_en:'Enables updates to the equalizer coefficients.',
    yout:'Equalized sample.',err:'Equalizer output minus the delayed training sample.',
    i_wb_cyc:'Bus cycle active.',i_wb_stb:'Register access request.',i_wb_we:'High for a write, low for a read.',
    i_wb_adr:'Register address.',i_wb_data:'Register write data.',o_wb_data:'Register read data.',o_wb_ack:'Bus acknowledgement.',
    o_un:'Controller output.',o_valid:'High when the controller output updates.',
    freq:'Cutoff frequency word.',ef:'Loads the cutoff frequency word.',
    x_out:'First coordinate after rotation.',y_out:'Second coordinate after rotation.',z_out:'Residual angle.',
    angle:'Rotation angle.',angle_residual_out:'Residual angle after the last iteration.',z:'Input angle.',
    sine:'Sine component.',cosine:'Cosine component.',total:'Sum of all operands.',
    sum_word:'Sum bits before the final carry propagation.',carry_word:'Carry bits before the final carry propagation.'
};
function modulePort(id,name){
    if(id==='lowpass_iir' && name==='di') return 'Input sample held throughout the eight-clock frame.';
    if(id.startsWith('cordic') && ['x','y'].includes(name)) return 'Input '+name+' coordinate.';
    if(name==='remainder')return id==='integer_sqrt'?'Input minus the square of the integer root.':'Dividend minus the product of the divisor and quotient.';
    if(name==='y')return ({
        nco_complex:'Complex oscillator sample. The real part is cosine and the imaginary part is sine.',
        phase_to_complex:'Complex phasor at the specified angle.',reciprocal_newton:'Fixed-point estimate of the reciprocal.',
        boxcar_moving_sum:'Sum of the samples in the current window.',bcd_converter:'Converted value in the selected output encoding.',
        csd_multiplier:'Product of the input and the constant coefficient.'
    })[id] || 'Filter output sample.';
    if(/^w[0-9]/.test(name)) return 'Tap '+name.match(/\d+/)[0]+' coefficient'+(name.includes('_im')?', imaginary part':name.includes('_re')?', real part':'')+'.';
    if(/^k[0-9]/.test(name))return 'Coefficient of tap '+name.slice(1)+'.';
    if(/^a[0-9]/.test(name))return 'Operand '+name.slice(1)+'.';
    const component=/^([xdye])_(re|im)$/.exec(name);
    if(component)return (component[2]==='re'?'Real':'Imaginary')+' component of the '+({x:'input',y:'output',d:'desired response',e:'error'})[component[1]]+'.';
    return portMeaning[name];
}
const simpleExamples={
    inPort:'For an input named `x`, the testbench expression `inputs = {"x": [3, 7]}` supplies 3 on the first clock and 7 on the second.',
    outPort:'For a signal connected directly from `x` to `y`, the samples in `run["y"].raw_real` equal the raw real input samples on `x`.',
    constant:'With the value set to 2, a multiplier connected to this block produces 14 for an input of 7.',
    ground:'A grounded select input on the 2-to-1 Multiplexer selects `din_1` on every clock.',
    terminate:'A divider with its remainder connected to Terminate can supply the quotient to another block without exposing a remainder port.',
    realImagToComplex:'An in-phase input of 3 and a quadrature input of −4 produce the complex value 3 − 4j.',
    complexToRealImag:'For an input of 3 − 4j, the real output is 3 and the imaginary output is −4.',
    lanePack:'Packing the pairs [1, 2] and [3, 4] produces [1, 2, 3, 4] in lane order.',
    laneUnpack:'Splitting [1, 2, 3, 4] into two equal groups produces [1, 2] on the first output and [3, 4] on the second.',
    demux2:'For an input of 7 and a selector value of 1, the first output is 0 and the second is 7.',
    multiportSwitch:'For the inputs 5, 8 and 13, a selector value of 2 returns 13.',
    ram:'A write of 17 to address 3 replaces its previous contents. A subsequent read of address 3 returns 17.',
    simpleDualRAM:'A write to address 3 can occur on the same edge as a read of address 5. The write leaves the contents of address 5 unchanged.',
    dualRAM:'With the write port at address 3 and the independent read port at address 5, only the first port can encounter a read during write at address 3.',
    trueDualRAM:'Port A can store 7 at address 0 on the same edge that port B stores 9 at address 1.'
};
const parameterMeaning={
    width:'Word length in bits.',dataBits:'Number of bits per data component.',weightBits:'Word length of each tap weight.',
    coefficientWidth:'Word length of each coefficient.',coefficientBits:'Word length of each coefficient.',
    fractionBits:'Number of input bits to the right of the binary point.',coefficientFractionBits:'Number of fractional bits per coefficient.',
    outputWidth:'Word length of the result.',outputFractionBits:'Fraction length of the result.',
    phaseWidth:'A full turn contains 2 raised to this number of phase counts.',
    addressBits:'Number of high-order phase bits used to select a point on the waveform.',
    addressRegisters:'Register stages before the synchronous ROM. Each stage adds one clock of delay.',
    outputRegisters:'Register stages following the calculation. Each stage adds one clock of delay.',
    amplitudeWidth:'Word length of each output component.',splitOutput:'Separate real and imaginary output ports when enabled.',
    taps:'Number of filter coefficients.',length:'Number of input samples in the moving window.',
    rateLog2:'Base-2 logarithm of the decimation factor. A value of 3 selects every eighth sample.',
    order:'Filter order. The number of coefficients is one greater than the order.',
    signed:'Interpret the operand words as signed values.',complexInput:'Apply the filter to both components of a complex sample.',
    muShift:'The adaptation step size is 2 raised to the negative of this value.',
    iterations:'Number of successive Newton corrections.',tableBits:'Number of bits used to address the initial estimate table.',
    guardBits:'Additional bits retained during intermediate calculations.',
    rounding:'Rounding rule applied when reducing precision.',overflow:'Overflow rule for values outside the output range.'
};

function fftReference(doc,picture) {
    const portGroup=(direction,title)=>'<h3>'+title+'</h3>'+
        doc.ports.filter(port=>port.direction===direction).map(port=>
            '<div class="ref-port"><div><code>'+html(port.name)+'</code> <span>'+html(port.type)+'</span></div>'+
            paragraph(port.description)+'</div>').join('');
    const parameters=doc.parameters.map(p=>{
        const value=typeof p.default==='boolean' ? (p.default?'on':'off') : p.default;
        return '<details><summary><strong>'+html(p.label)+'</strong> <code>'+html(p.name)+'</code>'+
            '<span>Default '+html(value)+'</span></summary>'+
            paragraph('**Values**  '+p.valid)+paragraph(p.description||parameterMeaning[p.name])+'</details>';
    }).join('');
    const example=paragraph('The input is a complex sinusoid with a frequency of 5/64 of the sample rate. Each 64-sample frame contains five periods of the sinusoid. The peak of the forward transform occurs at bin 5.')+
        '<details class="ref-source"><summary>Python testbench</summary><pre><code>'+html(doc.example)+'</code></pre></details>'+
        paragraph('For the default configuration, `valid` first equals 1 at sample index 132 of the recording. The value of bin 5 is **1025 + 0j**, one count above the exact scaled value of 1024. The magnitude of each remaining bin is at most one count.');
    return '<article class="flow-ref ref-manual" id="fft_64"><small>Modules / Transforms</small>'+
        '<h1>FFT</h1>'+paragraph(doc.summary)+'<figure class="block-figure">'+picture+'</figure>'+
        section('Description',paragraph(doc.overview)+paragraph(doc.timing))+
        section('Example','<h3>Locate a tone in a 64-point spectrum</h3>'+example)+
        section('Ports',paragraph('Widths below apply to the default configuration.')+portGroup('input','Input')+portGroup('output','Output'))+
        section('Parameters',parameters)+
        section('Latency',paragraph('Latency is the number of enabled rising edges from acceptance of the first input sample through assertion of `valid`. The Python indices assume that `enable` remains high and sample 0 arrives on the first edge.')+
            table(['64-point output order','Pipelined','Enabled clocks','First Python index'],doc.latencies)+
            paragraph('For a frame of N samples, the delay in bit-reversed order is N − 1 + log₂ N enabled clocks. Pipelining adds 2(log₂ N − 1) clocks. Natural order adds another N clocks.'))+
        section('Algorithm',paragraph(doc.how)+paragraph('For the default forward transform, the ideal result in bin k is')+
            mathBlock(String.raw`Y[k]=\frac{1}{N}\sum_{n=0}^{N-1}x[n]\,e^{-j2\pi kn/N}`)+
            paragraph('The finite precision of the twiddle factors and rounding at each stage can change the result by a few counts. A component that exceeds the range of the output quantizer saturates.'))+
        section('Limitations',paragraph(doc.notes[0])+paragraph('The frame counter responds to `sync` even when `enable` is low. To preserve the current frame during a stall, hold `sync` low.'))+
        section('Related module',paragraph(doc.notes[1]))+'</article>';
}

function reference(id,item,name,purpose,use,category){
    const module=isStandardModule(id);
    const doc=difi[id] ? {} : JSON.parse(read('flow-hdl/public/help/'+(module?'modules':'primitives')+'/'+id+'.json'));
    const info = (doc.ports??[]);
    const type=p=>(p.dataType==='complex'?'complex ':'')+(p.signed?'s':'u')+(p.fractionBits?'Q'+(p.widthValue-p.fractionBits-Number(p.signed))+'.'+p.fractionBits:p.widthValue);
    function ports(list, direction){
        const known=info.filter(p=>p.direction.startsWith(direction));
        const rows=list.map(p=>{
            const detail=known.find(x=>x.name===p.name);
            const usage=difi[id] ? difiPorts[p.name] || difiPorts[p.name.replace(/^(tx|rx)_/,'')] : detail?.description || p.description || (module && modulePort(id,p.name));
            if(module && id!=='fft_64') assert(usage,id+' '+p.name);
            return [p.name,type(p),usage||''];
        });
        if(!module) for(const p of known) if(!list.some(x=>x.name===p.name)) rows.push([p.name,'Optional',p.description]);
        return rows.length ? '<h3>'+(direction==='in'?'Input':'Output')+'</h3>'+(rows.some(r=>r[2]) ? table(['Port','Default type','Use'],rows) : table(['Port','Default type'],rows.map(r=>r.slice(0,2)))) : '';
    }
    const settings = module ? doc.parameters ?? [] : item.params.map(p=>{
        const help=doc.parameters?.find(x=>x.name===p.id);
        return {...help,name:p.id,label:p.name,default:p.value??help?.default,description:help?.description||p.description};
    });
    const format=value=>Array.isArray(value)?value.join(', '):String(value);
    const parameters=settings.map(p=>{
        const bundled=p.bundled!==undefined && format(p.bundled)!==format(p.default);
        const label=p.label && p.label!==p.name ? '<strong>'+html(p.label)+'</strong> ' : '';
        return '<details><summary>'+label+'<code>'+html(p.name)+'</code>'+
            (p.default===undefined?'':'<span>Default '+html(format(p.default))+'</span>')+'</summary>'+
            (bundled?paragraph('**Module value**  '+format(p.bundled)):'')+
            (p.valid?paragraph('**Values**  '+p.valid):'')+paragraph(p.description||parameterMeaning[p.name])+'</details>';
    }).join('');
    const latency=contracts[id]?.timing.latency;
    const delay=modules.get(id)?.graph.dataLatency;
    const timing=id==='nco_complex' ? 'The phase path has one synchronous ROM stage. The supplied module has one address register and no output register, for a delay of two clocks. The frequency translator adds an output register. Its phase delay is three clocks, and its tuning delay is four clocks.' : latency?.kind==='fixed' ? (latency.value===0?'The output follows the input within the same clock cycle.':'Latency in clocks: '+latency.value) : id==='delay'?'The Delay setting determines how many enabled clocks a sample spends in the block.':doc.timing || (delay>0?'The supplied configuration has a data delay of '+delay+(delay===1?' clock.':' clocks.'):'');
    const {algorithm,example=""}=workedExample(id,{section,paragraph,table});
    if(module && !difi[id] && id!=='fft_64') assert(example,'Missing worked example for '+id);
    const extra=(category==='Fixed streaming modules' ? paragraph('Vectors displays the value before each rising edge. Python records the value after the edge. A register update at Python index 3 appears at clock 4 in Vectors.') : '')+(difi[id]??[]).map(([h,p])=>section(h,paragraph(p))).join('');
    const examples=paragraph(simpleExamples[id])+(doc.examples??[]).map(e=>'<h3>'+html(e.title)+'</h3>'+table(e.headers,e.rows)+paragraph(e.note)).join('');
    const sample=id==='delay' ? section('Example',paragraph('With Delay set to 2 and Initial Value set to 0, the first input appears at the output on clock 2.')+table(['Clock','Input','Output'],[[0,10,0],[1,20,0],[2,30,10],[3,40,20]])) : (example ? examples : section('Examples',examples));
    const flow=difi[id] && id!=='difi_time' ? section('Timing',paragraph('A transfer takes place on the clock when both valid and ready are high. If ready drops, the sender holds the current word and its last flag with valid high until the receiver accepts it.')) : '';
    const tests=modules.get(id)?.tests?.map(t=>t.name)??[];
    const formula=(/`([^`]+)`/.exec(doc.algorithm??'')?.[1]??'');
    const picture=blockPicture({id,title:name,
        inputs:item.inputPorts.map(p=>({name:p.name,caption:module?type(p):''})),
        outputs:item.outputPorts.map(p=>({name:p.name,caption:module?type(p):''})),
        formula:formula.includes('=')&&formula.length<=40?formula:'',
        footer:latency?.kind==='fixed'?(latency.value===0?'Combinational':latency.value+' clock'+(latency.value===1?'':'s')):''});
    if(id==='fft_64') return articles.push(fftReference(doc,picture));
    const description=use.replace(/`[^`]+`|\b[a-z]+_[a-z_0-9]+\b/g,word=>word.startsWith('`')?word:'`'+word+'`');
    articles.push('<article class="flow-ref ref-manual" id="'+id+'"><small>'+html(category)+'</small><h1>'+html(name)+'</h1>'+
        paragraph(purpose)+'<figure class="block-figure">'+picture+'</figure>'+
        section('Description',paragraph(description))+example+sample+
        packetReference(id,{section,paragraph,table})+extra+
        section('Ports',ports(item.inputPorts,'in')+ports(item.outputPorts,'out'))+
        section('Parameters',parameters)+
        (id==='difi_axil'?section('Register map',table(['Byte offset','Register'],offsets)):'')+
        section('Data types',paragraph(({
            inPort:'The input port defines the signedness and word length of each component. The fraction length specifies the binary point.',
            quantize:'The output port specifies the fixed-point format. Saturation clips to the nearest representable endpoint. Wrap retains the low bits of the rounded result.'
        })[id]??doc.dataTypes))+flow+section('Timing',paragraph(timing))+
        (algorithm||section('Algorithm',paragraph(doc.algorithm)))+
        section('Testbenches',tests.map(t=>'<code>'+html(t)+'</code> ').join(''))+'</article>');
}

const used=new Set();
const categories=Object.entries(guide).map(([title,entries])=>{
    const rows=Object.entries(entries).map(([id,[purpose,use]])=>{
        const item=catalog.get(id);
        assert(item && !used.has(id) && purpose && use,id);
        used.add(id);
        const title=aliases[id]??display(item.name);
        const name=title[0].toUpperCase()+title.slice(1);
        reference(id,item,name,purpose,use,title);
        const details=[['Inputs',names(item.inputPorts)],['Outputs',names(item.outputPorts)]];
        const latency=contracts[id]?.timing.latency;
        if(latency){
            details.push(['Timing',latency.kind==='parameter'?'Set by Delay':latency.value===0?'Combinational':latency.value+' clock']);
            details.push(['Settings',item.params.map(p=>p.name).join(', ')]);
        }
        return `<details id="${id}">
<summary><strong>${html(name)}</strong><span>${html(purpose)}</span></summary>
<div class="usage"><p>${markup(use)}</p>
<dl>${details.filter(([,v])=>v).map(([k,v])=>`<dt>${k}</dt><dd>${html(v)}</dd>`).join('')}</dl>
<a href="reference.html#${id}" aria-label="Open docs for ${html(name)}">Open docs →</a></div></details>`;
    });
    const kind=isStandardModule(Object.keys(entries)[0])?'Modules':'Blocks';
    return `<section data-kind="${kind}"><h3>${kind} / ${html(title)}</h3>\n${rows.join('\n')}\n</section>`;
});
for(const article of articles){
    assert(article.includes('<h2>Description</h2>') && article.includes('<h2>Ports</h2>'),article.slice(0,80));
    assert(!article.includes('undefined') && !article.includes('[object Object]'),article.slice(0,80));
}
assert.deepEqual(used,new Set(catalog.keys()),'Guide must match the editor library');
const page=new URL('site/library.html',root);
const original=read('site/library.html');
const content=original.replace(/<!-- catalog -->[^]*<!-- end catalog -->/,()=>`<!-- catalog -->\n${categories.join('\n')}\n<!-- end catalog -->`);
if(process.argv.includes('--check'))assert(content===original,'Regenerate site/library.html with scripts/site-library.mjs');
else writeFileSync(page,content);
console.log(used.size+' library entries checked');
const referencePage = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Hardware reference | FlowHDL</title>
<link rel="stylesheet" href="style.css">
<style>
${read('site/reference.css')}
body{max-width:900px;padding:2em 0}
nav{display:flex;align-items:center;justify-content:space-between;gap:1em;flex-wrap:wrap;font:14px var(--mono);padding-bottom:1em;border-bottom:2px dotted #aaa9a5}
article:not(:target),main:has(:target)>p{display:none}
article{scroll-margin-top:5em}
</style>
</head>
<body>
<nav><a href="library.html">← Blocks and modules</a><a href="index.html">FlowHDL</a></nav>
<main><p>Choose a block or module from the <a href="library.html">library</a>.</p>
${articles.join('\n')}
</main></body></html>
`;
if(process.argv.includes('--check'))assert(referencePage===read('site/reference.html'),'Regenerate reference.html');
else writeFileSync(new URL('site/reference.html',root),referencePage);
