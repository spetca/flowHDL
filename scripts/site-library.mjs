// node --experimental-strip-types scripts/site-library.mjs [--check]
import {packetReference,workedExample} from './reference-examples.mjs';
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

const aliases={cic_decimate4:"CIC decimator ×4",cic_interpolate4:"CIC interpolator ×4",hilbert_11:"11-tap Hilbert transformer",lms_equalizer:"Five-tap LMS equalizer",fft64_stream:"Streaming FFT-64",pid_wishbone:"Wishbone PID controller",difi_core:'DIFI duplex core',difi_rx:'DIFI receiver',difi_framer:'DIFI framer',difi_pack:'DIFI I/Q packer',difi_time:'DIFI timebase',difi_axil:'DIFI AXI-Lite transmitter',difi_tx:'DIFI transmitter',nco_complex:'NCO · tuning word to complex',phase_to_complex:'Phase → complex',nco_address:'Phase address decoder'};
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
inPort:['Brings a signal into the design.','The port name is the key your Python testbench uses. For a port named x, inputs["x"] holds the samples in the type you chose.'],
outPort:['Exposes a signal outside the design.','If you name this port y, run["y"] contains the samples from the wire connected to it.'],
constant:['Supplies the same value every clock.','A constant of 2 on one input of a multiplier doubles the signal on the other input.'],
ground:['Drives a signal to zero.','Use ground for an unused input that must stay low, such as a reset you never assert.'],
terminate:['Ends a signal path without adding an output.','If you only need the quotient from a divider, connect the remainder to this block.']},
'Arithmetic and precision':{
adder:['Adds two signals.','The sum of two unsigned bytes can reach 510. Check that the next block has room for the extra bit.'],
subtractor:['Subtracts the second input from the first.','For a control loop, put the target on din_0 and the measured value on din_1. A positive error means the measurement is below target.'],
multiplier:['Multiplies two signals.','To shift a signal in frequency, multiply each complex sample by the corresponding sample from a complex oscillator.'],
gain:['Multiplies a signal by a fixed integer.','With Gain set to 3, an input of 4 gives 12.'],
negate:['Changes the sign of a value.','A signed input of −3 becomes 3. On a complex wire, both components change sign.'],
abs:['Returns absolute value or complex magnitude.','The complex input 3 + 4j has magnitude 5. The output is unsigned.'],
quantize:['Converts a signal to a chosen fixed-point format.','When you reduce precision, the number of fractional bits sets the step size. The overflow setting determines what happens outside the new range.']},
'Registers and feedback':{
delay:['Stores samples for a chosen number of clocks.','With Delay set to 1, the output shows the previous sample. Initial Value is what you see before the first sample arrives.'],
accumulator:['Adds each new sample to a running sum.','If the sum starts at zero, adding 12 followed by 5 brings it to 17. A four-bit unsigned register wraps to 1.']},
'Bits and logic':{
bitShiftLeft:['Moves bits toward the most significant end.','A left shift of two bits multiplies by four if the result fits. For example, 3 becomes 12.'],
bitShiftRight:['Moves bits toward the least significant end.','For signed data, an arithmetic right shift copies the sign bit into the vacated positions.'],
bitConcat:['Joins several bit fields into one word.','The field on din_0 occupies the high end of the word. The input count determines how many fields you can join.'],
bitSlice:['Extracts an inclusive range of bits.','For the upper nibble of a byte, use hi = 7 and lo = 4. Both endpoints count.'],
bitRotate:['Wraps bits from one end of a word to the other.','Rotating 10000001 left by one bit gives 00000011 because the leftmost bit wraps around.'],
logicalAnd:['Keeps bits set in both inputs.','A mask of 00001111 keeps the low four bits of a byte and clears the rest.'],
logicalOr:['Sets a bit if either input has it set.','A mask of 1 sets the low bit without changing any other bit.'],
logicalXor:['Marks bits that differ between inputs.','To find which bits changed, compare a word with its previous value. Each 1 in the result marks a difference.'],
logicalNot:['Inverts every bit of a word.','On a one-bit wire, this turns an active-low control into an active-high control.'],
compare:['Tests a numeric relation and returns one bit.','With gt selected, the output goes high when the sample on din_0 exceeds the threshold on din_1.']},
'Routing and complex signals':{
realImagToComplex:['Combines real and imaginary components into one complex wire.','Real carries I and Imag carries Q. Both components need the same width and binary point.'],
complexToRealImag:['Splits a complex wire into two real signals.','Use the Real output for the I path and Imag for the Q path.'],
lanePack:['Groups parallel samples on one wire.','The first group of lanes comes from din_0. Set the input count to the number of groups you want to pack.'],
laneUnpack:['Separates parallel samples into lane groups.','If you packed two groups of samples onto one wire, choose two outputs to recover the groups.'],
mux2:['Selects one of two inputs.','A high sel selects din_0. A low sel selects din_1.'],
muxN:['Selects a data input by index.','The value of sel is the input number, starting at 0 for din_0.'],
demux2:['Routes one input to one of two outputs.','A sel value of 0 sends the input to dout_0, while 1 sends it to dout_1. The unused output reads zero.'],
multiportSwitch:['Switches between several sources using an unsigned index.','With four sources, sel ranges from 0 to 3 in the order you connected them.']},
'Memory':{
rom:['Reads a constant table on a clock edge.','The first word in the comma-separated list lives at address zero. The unsigned address must be wide enough to reach the last word.'],
ram:['Reads and writes through one address port.','A write takes one clock with Write enable high. Address selects which word in the memory receives Write data.'],
simpleDualRAM:['Writes one address while reading another.','When `we` is high, the memory writes din_1 at address din_0. The read address on din_2 is independent.'],
dualRAM:['Adds readback at the write address to an independent read port.','One output reads back the write address while the other reads an independent address. Each has its own policy for a read during a write.'],
trueDualRAM:['Provides two read/write ports on a shared clock.','Each port has its own address and write controls. Avoid writing the same address from both ports on the same clock.']},
'Packet framing':{
difi_core:['Send and receive DIFI packets on independent 32-bit interfaces.', 'For signed I/Q, tx_pairs gives the pair count and tx_bits gives the width of each component. A tx_pairs value of zero selects a payload you’ve already packed.'],
difi_rx:['Recover signed I/Q and forward metadata for one stream.', 'The receiver uses 16-bit components until a signal context packet for stream_id sets bit_depth. Your sample consumer controls iq_ready independently of the metadata consumer’s meta_ready.'],
difi_framer:['Add a seven-word header to a variable-length packet.', 'A one-clock start pulse while idle captures the class codes and timestamp. The length in packet_words includes the header. The framer raises `invalid` if it rejects the descriptor. Hold body_word with body_valid high until body_ready accepts it.'],
difi_pack:['Pack signed samples into network-order payload words.', 'Each component takes 4 to 16 bits, as set by bit_depth. Mark the final pair with iq_last so the packer can pad the last word.'],
difi_time:['Track sample count or picoseconds without accumulating rounding error.', 'For a sample rate of rate_hz, divide 10¹² by rate_hz. The integer quotient goes in period_ps and the leftover part goes in remainder. After one load pulse, pulse advance once per sample.'],
difi_axil:['Program a DIFI transmitter with 32-bit AXI4-Lite writes.', 'The descriptor occupies byte offsets 0 through 20. Offset 24 accepts body words, and a write of 1 to offset 28 starts transmission.'],
difi_tx:['Encodes DIFI Basic Data Plane context and 16-bit I/Q packets.','A one-clock pulse on start while idle selects the packet to send. A high context_packet selects context and a low value selects 256 I/Q pairs. Keep each pair on the bus with iq_valid high until iq_ready accepts it.']},
'Oscillators and phase':{
nco_complex:['Generates a complex sinusoid from a tuning word.','The tuning word sets how far the oscillator advances each clock. Use phase_offset to change the starting angle while keeping phase_reset low.'],
phase_to_complex:['Converts a phase word into a complex sample.','To rotate a signal by a fixed angle, hold phase constant and multiply the signal by y.'],
nco_address:['Decodes a phase into quarter-wave lookup addresses and signs.','The quadrant of phase determines which way to read the tables. Use sin_addr and cos_addr for the lookups and the sign bits to restore the full waveform.'],
dds_synthesizer:['Generates sine samples with a phase accumulator.','With phase_offset at zero, changing ftw changes how quickly phase_out advances through the sine table.'],
quadrature_oscillator:['Generates sine and cosine together by recursive rotation.','The oscillator advances while en is high. A low en holds both outputs at their current values.'],
waveform_generator:['Produces sine, cosine, square and sawtooth waves.','All four outputs share the same phase_inc. With en high, you can switch waveforms without restarting the phase.']},
'Filters and sample rates':{
fir_filter:['Applies a configurable finite impulse response filter.','An impulse on x makes the coefficients visible at y after the pipeline delay. This is a quick way to check the tap order.'],
boxcar_moving_sum:['Sums the latest eight samples.','With a steady input of 1, the sum rises to 8 as the window fills.'],
cic_decimator:['Reduces the sample rate by eight using integrators and comb filters.','The filter takes a sample on x every clock. A high valid marks a new sample on y.'],
halfband_filter:['Filters a signal with a symmetric 31-tap halfband response.','For decimation by two, filter the full-rate stream at x before taking every other sample from y.'],
iir_average:['Smooths a signal with an exponential average.','With the default weighting, each update moves y about one sixteenth of the remaining distance to x.'],
lowpass_iir:['Filters samples with a programmable low-pass response.','A pulse on `ef` loads the cutoff word from `freq`. Each sample on `di` must stay in place for the full eight-clock frame.'],
programmable_fir:['Filters data using four parallel coefficient inputs.','Each enabled clock accepts a sample on data_in with coefficients k0 through k3. A high valid_out marks the result on data_out.'],
serial_fir:['Shares one multiplier across eight filter taps.','Pulse `clken` at the start of the frame and hold data_in steady for nine clocks while the multiplier works through k0 to k7. The filter raises `valid` when the result is ready.'],
da_fir:['Uses table lookups to calculate a filter’s weighted sum.','A unit impulse at x lets you read the coefficients in order at y.']},
'Adaptive filters':{
lms_filter:['Adjusts filter weights using the least mean squares algorithm.','With enable high, the filter adjusts its weights to bring the filtered signal closer to the target d. The error e shows how far off it is.'],
nlms_filter:['Scales each weight update by the input energy.','To see how normalization affects the error e, change the level of x while keeping the target d fixed and enable high.'],
complex_lms:['Learns a complex response from paired I and Q samples.','On each enabled clock, x_re and x_im carry one complex sample. The target on d_re and d_im lets you check the error in each component.']},
'Transforms and rotation':{
fft_64:['Computes a 64-point fast Fourier transform.','On the first clock with `enable` high, present the first sample on x_re and x_im and pulse `sync`. While `valid` is high, `index` gives the position of the sample on y_re and y_im in the output frame.'],
cordic_rotator:['Rotates a two-dimensional vector with shift-and-add stages.','The angle input uses 2²³ counts per π radians. The rotation also scales the vector on x and y, so allow for gain at x_out and y_out.'],
cordic_sincos:['Calculates scaled sine and cosine by rotating a vector.','For a vector of amplitude x starting on the real axis, set y to zero. For a rotation through angle z, divide x_out and y_out by about 1.647 to recover the scaled cosine and sine.']},
'Fixed streaming modules':{
cic_decimate4:["Reduces the sample rate by a factor of four.","Supply a signed byte on data_in every clock. The comb output changes one clock after out_dv, so delay the strobe by one clock before using it as an output enable."],
cic_interpolate4:["Produces four output samples for each input sample.","Raise in_dv once every four clocks with the new sample on data_in. The output runs at the full clock rate."],
hilbert_11:["Computes the quadrature component of a real signal.","The filter uses the upper byte of filter_in. To form an analytic signal, align the real path with the center of the impulse response."],
lms_equalizer:["Adapts a five-tap filter to a training signal.","Apply the received samples to xin and the desired response to dxin. Raising adapt_en feeds the signed error back to the taps."],
fft64_stream:["Computes a forward 64-point transform of signed complex samples.","Pulse start one enabled clock before the first pair on dr and di. With ed high, supply 64 consecutive pairs. Bin zero follows rdy by one enabled clock."],
pid_wishbone:["Calculates a control value on each measurement write.","The gains occupy byte offsets 0 through 8 in steps of four. Write the setpoint at offset 12. A write to offset 16 supplies the measurement and starts the update."],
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
        ['Try a loopback', 'The `signed_loopback` test in `difi_core` needs no network connection. With `loopback` high, the transmitter sends a context packet announcing 12-bit samples, followed by four I/Q pairs. Keep `loopback` high until both paths drain.'],
        ['What to look for', 'In Results, find the first clock where `rx_iq_valid` and `iq_ready` are both high. The first pair is −2048 on `rx_i_sample` and 2047 on `rx_q_sample`. The next pair (−1, 1) spans two words on the bus, yet both components arrive together.'],
        ['Connect your own stream', 'With `loopback` low, the network interface takes outgoing words from `tx_word` and supplies incoming words on `rx_word`. The receiver expects `rx_stream_id` to match the sender.'],
        ['Export AXI', 'In the standalone core, Export AXI sits beside Show HDL. Choose TX or RX for one direction, or duplex for both. If you need AXI4-Lite control, the subsystem ZIP includes a register map and a Python driver.'],
        ['Throughput', 'The AXI transmitter buffers up to 1,024 signed 16-bit pairs until TLAST. It pauses input while sending the frame. Even with a wider bus, the core processes one 32-bit word per clock. Check TREADY in the clock domain of each interface.']
    ],
    difi_rx: [
        ['Read a packet', 'The first byte of the DIFI header goes in bits 31 to 24. If you only need I/Q samples, tie `meta_ready` high so metadata can drain.'],
        ['Sample timing', 'With 16-bit components and no stalls, the first pair transfers two clocks after its payload word arrives. Subsequent pairs can arrive on consecutive clocks. Narrower samples can take several clocks to unpack.'],
        ['Test a pause', 'The `line_rate` test sends consecutive packets. Compare its `word_ready` trace with `backpressure`, where the consumer pauses.']
    ],
    difi_tx: [
        ['Send a context packet', 'With `word_ready` high, pulse `start` for one clock while `context_packet` is high. Once `busy` clears, you can send data with the same stream ID.'],
        ['Send samples', 'In the `iq_stream` test, the upper half of each payload word holds I and the lower half holds Q. For a packet length other than 256 pairs, use `difi_core`.']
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
function reference(id,item,name,purpose,use,category){
    const module=isStandardModule(id);
    const doc=difi[id] ? {} : JSON.parse(read('flow-hdl/public/help/'+(module?'modules':'primitives')+'/'+id+'.json'));
    const info = (doc.ports??[]);
    const type=p=>(p.dataType==='complex'?'complex ':'')+(p.signed?'s':'u')+(p.fractionBits?'Q'+(p.widthValue-p.fractionBits-Number(p.signed))+'.'+p.fractionBits:p.widthValue);
    function ports(list, direction){
        const known=info.filter(p=>p.direction.startsWith(direction));
        const rows=list.map(p=>{
            const detail=known.find(x=>x.name===p.name);
            const usage=difi[id] ? difiPorts[p.name] || difiPorts[p.name.replace(/^(tx|rx)_/,'')] : detail?.description || p.description;
            if(difi[id]) assert(usage,id+' '+p.name);
            return [p.name,type(p),usage||''];
        });
        if(!module) for(const p of known) if(!list.some(x=>x.name===p.name)) rows.push([p.name,'Optional',p.description]);
        return section(direction==='in'?'Inputs':'Outputs',rows.some(r=>r[2]) ? table(['Port','Default type','Use'],rows) : table(['Port','Default type'],rows.map(r=>r.slice(0,2))));
    }
    const settings=item.params.map(p=>{
        const help=doc.parameters?.find(x=>x.name===p.id);
        return [p.name, String(p.value??help?.default??''),p.description||help?.description||'',help?.valid??''];
    });
    const latency=contracts[id]?.timing.latency;
    const timing=latency?.kind==='fixed' ? (latency.value===0?'The output follows the input within the same clock cycle.':'Latency in clocks: '+latency.value) : id==='delay'?'The Delay setting determines how many enabled clocks a sample spends in the block.':doc.timing;
    const example=workedExample(id,{section,paragraph,table});
    if(module && !difi[id]) assert(example,'Missing worked example for '+id);
    const extra=(category==='Fixed streaming modules' ? paragraph('The examples count clocks from zero in Vectors, before the rising edge. Python records outputs after the edge, so a register update at index 3 in the test appears at clock 4 in Vectors.') : '')+(difi[id]??[]).map(([h,p])=>section(h,paragraph(p))).join('');
    const sample=id==='delay' ? section('Example',paragraph('With Delay set to 2 and Initial Value set to 0, the first input appears at the output on clock 2.')+table(['Clock','Input','Output'],[[0,10,0],[1,20,0],[2,30,10],[3,40,20]])) : '';
    const flow=difi[id] && id!=='difi_time' ? section('Timing',paragraph('A transfer takes place on the clock when both valid and ready are high. If ready drops, the sender holds the current word and its last flag with valid high until the receiver accepts it.')) : '';
    const tests=modules.get(id)?.tests?.map(t=>t.name)??[];
    const formula=(/`([^`]+)`/.exec(doc.algorithm??'')?.[1]??'');
    const picture=blockPicture({id,title:name,
        inputs:item.inputPorts.map(p=>({name:p.name,caption:module?type(p):''})),
        outputs:item.outputPorts.map(p=>({name:p.name,caption:module?type(p):''})),
        formula:formula.includes('=')&&formula.length<=40?formula:'',
        footer:latency?.kind==='fixed'?(latency.value===0?'Combinational':latency.value+' clock'+(latency.value===1?'':'s')):''});
    articles.push('<article class="flow-ref" id="'+id+'"><small>'+html(category)+' / '+html(id)+'</small><h1>'+html(name)+'</h1>'+paragraph(purpose)+'<figure class="block-figure">'+picture+'</figure>'+section('How to use it',paragraph(use.replace(/\b[a-z]+_[a-z_0-9]+\b|\bloopback\b/g,word=>'`'+word+'`')))+packetReference(id,{section,paragraph,table})+extra+example+sample+flow+
        (id==='reciprocal_newton'?'':section('How it works',paragraph(doc.how||doc.algorithm)))+section('Timing',paragraph(timing))+
        (id==='difi_axil'?section('Register map',table(['Byte offset','Register'],offsets)):'')+
        section('Settings',table(['Setting','Default','Use','Range'],settings))+section('Data types',paragraph(doc.dataTypes))+
        ports(item.inputPorts,'in')+ports(item.outputPorts,'out')+
        section('Testbenches',tests.length?paragraph('Open '+id+' from Modules and select a test in Testbench.')+tests.map(t=>'<code>'+html(t)+'</code> ').join(''):'')+'</article>');
}

const used=new Set();
const categories=Object.entries(guide).map(([title,entries])=>{
    const rows=Object.entries(entries).map(([id,[purpose,use]])=>{
        const item=catalog.get(id);
        assert(item && !used.has(id) && purpose && use,id);
        used.add(id);
        const name=aliases[id]??display(item.name);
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
