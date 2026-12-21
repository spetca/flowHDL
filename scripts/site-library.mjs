// node --experimental-strip-types scripts/site-library.mjs [--check]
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

const aliases={difi_core:'DIFI duplex core',difi_rx:'DIFI receiver',difi_framer:'DIFI framer',difi_pack:'DIFI I/Q packer',difi_time:'DIFI timebase',difi_axil:'DIFI AXI-Lite transmitter',difi_tx:'DIFI transmitter',nco_complex:'NCO · tuning word to complex',phase_to_complex:'Phase → complex',nco_address:'Phase address decoder'};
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
inPort:['Brings a signal into the design.','Name the port x and set its type. Use x as the input key in your Python testbench.'],
outPort:['Exposes a signal outside the design.','Connect the last block to this port. Name it y to read run["y"] in Python.'],
constant:['Supplies the same value every clock.','Set Value to 2 and connect it to a multiplier to double a signal.'],
ground:['Drives a signal to zero.','Connect it to an unused input that must stay low.'],
terminate:['Ends a signal path without adding an output.','Connect an unused result, such as a divider’s remainder, to this sink.']},
'Arithmetic and precision':{
adder:['Adds two signals.','Wire one operand to each input. Check the output width before connecting a narrower port.'],
subtractor:['Subtracts the second input from the first.','Connect a target to din_0 and a measurement to din_1 to calculate the error.'],
multiplier:['Multiplies two signals.','Connect a complex sample and an oscillator output to shift the sample’s frequency.'],
gain:['Multiplies a signal by a fixed integer.','Set Gain to 3 and drive the input with 4. Check for 12 at the output.'],
negate:['Changes the sign of a value.','Connect a signed sample. An input of −3 gives 3.'],
abs:['Returns absolute value or complex magnitude.','Connect a complex signal. For 3 + 4j, the unsigned magnitude is 5.'],
quantize:['Converts a signal to a chosen fixed-point format.','Set the output width and fractional bits. Choose rounding and overflow behavior before reducing precision.']},
'Registers and feedback':{
delay:['Stores samples for a chosen number of clocks.','Set Delay to 1 to make a register. Set its reset value and enable the optional control ports as needed.'],
accumulator:['Adds each new sample to a running sum.','Set the reset value to zero. Drive 1, 2, 3 on successive enabled clocks to get 1, 3, 6.']},
'Bits and logic':{
bitShiftLeft:['Moves bits toward the most significant end.','Set Amount to 2. A value of 3 becomes 12 if the output has enough bits.'],
bitShiftRight:['Moves bits toward the least significant end.','Set Amount to 1. Select arithmetic shift to extend the sign of a signed input.'],
bitConcat:['Joins several bit fields into one word.','Set the input count. Connect the most significant field to din_0.'],
bitSlice:['Extracts an inclusive range of bits.','Set hi to 7 and lo to 4 to extract the upper four bits of a byte.'],
bitRotate:['Wraps bits from one end of a word to the other.','Rotate the byte 10000001 left by one bit to get 00000011.'],
logicalAnd:['Keeps bits set in both inputs.','Connect a byte and the mask 00001111 to keep the low four bits.'],
logicalOr:['Sets a bit if either input has it set.','Connect a word and a mask of 1 to set its least significant bit.'],
logicalXor:['Marks bits that differ between inputs.','Connect the original and updated words. A 1 marks each changed bit.'],
logicalNot:['Inverts every bit of a word.','Connect a one-bit control signal to reverse its polarity.'],
compare:['Tests a numeric relation and returns one bit.','Choose gt and connect a sample to din_0 and a threshold to din_1. The result is high above the threshold.']},
'Routing and complex signals':{
realImagToComplex:['Combines real and imaginary components into one complex wire.','Connect I to Real and Q to Imag. Use the same width and binary point for both.'],
complexToRealImag:['Splits a complex wire into two real signals.','Connect the complex signal and route Real and Imag to separate processing paths.'],
lanePack:['Groups parallel samples on one wire.','Set the input count. Wire the sample groups in lane order, starting with din_0.'],
laneUnpack:['Separates parallel samples into lane groups.','Choose the output count to match the groups you packed. Connect each output to its own processing path.'],
mux2:['Selects one of two inputs.','Drive sel high for din_0 or low for din_1.'],
muxN:['Selects a data input by index.','Set the input count. Drive sel with 0 for din_0 or 1 for din_1.'],
demux2:['Routes one input to one of two outputs.','Set sel to 0 for dout_0 or 1 for dout_1. The other output reads zero.'],
multiportSwitch:['Switches between several sources using an unsigned index.','Connect the sources in order. With four inputs, use sel values 0 through 3.']},
'Memory':{
rom:['Reads a constant table on a clock edge.','Enter comma-separated words starting at address zero. Connect an unsigned address wide enough for the table.'],
ram:['Reads and writes through one address port.','Set the depth. Drive Address and Write data, then raise Write enable for one clock.'],
simpleDualRAM:['Writes one address while reading another.','Drive din_0 with the write address, din_1 with data and din_2 with the read address. Pulse we to write.'],
dualRAM:['Adds readback at the write address to an independent read port.','Connect the write address, data, read address and we. Choose the read-during-write policy for each output.'],
trueDualRAM:['Provides two read/write ports on a shared clock.','Connect address, data and write enable for each port. Avoid simultaneous writes to the same address.']},
'Packet framing':{
difi_core:['Send and receive DIFI packets on independent 32-bit interfaces.', 'To send I/Q samples, set tx_pairs to the number of pairs and tx_bits to the width of each component. For an already packed payload, set tx_pairs to zero. To test without a network, set loopback high before starting and leave it high until both paths drain.'],
difi_rx:['Recover signed I/Q and forward metadata for one stream.', 'Set stream_id. Transfer word and word_last with word_valid and word_ready. Accept samples with iq_ready and control words with meta_ready. A context sets bit_depth. The reset default is 16.'],
difi_framer:['Add a seven-word header to a variable-length packet.', 'Set the class codes, timestamp and packet_words including the header. Pulse start while idle. Hold body_word and body_valid until body_ready. Check invalid for a rejected descriptor.'],
difi_pack:['Pack signed samples into network-order payload words.', 'Hold bit_depth at 4 through 16. Assert iq_last with the final pair. For N pairs of width B, set framer padding to (-2 × N × B) modulo 32.'],
difi_time:['Track sample count or picoseconds without accumulating rounding error.', 'Set period_ps and remainder to the quotient and remainder of 10¹² divided by rate_hz. Pulse load once and advance once per sample.'],
difi_axil:['Program a DIFI transmitter with 32-bit AXI4-Lite writes.', 'Write the descriptor at byte offsets 0 through 20. Queue body words at 24. Write 1 to offset 28 to start and read it for status.'],
difi_tx:['Encodes DIFI Basic Data Plane context and 16-bit I/Q packets.','Set stream_id and UTC time. Pulse start while idle with context_packet high for context or low for 256 I/Q pairs. Hold each pair with iq_valid until iq_ready. Accept word when word_valid and word_ready are high. word_last marks the end of the packet.']},
'Oscillators and phase':{
nco_complex:['Generates a complex sinusoid from a tuning word.','Set tuning for the frequency and phase_offset for the initial angle. Hold phase_reset low to let the phase advance.'],
phase_to_complex:['Converts a phase word into a complex sample.','Supply the phase for each clock. Connect y to a complex multiplier to rotate another signal.'],
nco_address:['Decodes a phase into quarter-wave lookup addresses and signs.','Connect phase to the decoder. Feed sin_addr and cos_addr into tables and apply the corresponding sign bits.'],
dds_synthesizer:['Generates sine samples with a phase accumulator.','Drive ftw with the frequency tuning word. Set phase_offset to zero and observe ampl and phase_out.'],
quadrature_oscillator:['Generates sine and cosine together by recursive rotation.','Hold en high to advance the oscillator. Pull it low to hold the current pair.'],
waveform_generator:['Produces sine, cosine, square and sawtooth waves.','Set phase_inc and raise en. Select the output for the waveform you need.']},
'Filters and sample rates':{
fir_filter:['Applies a configurable finite impulse response filter.','Choose the coefficients and sample format. Send an impulse into x and inspect the response at y.'],
boxcar_moving_sum:['Sums the latest eight samples.','Drive x with ones. The sum reaches eight when the window fills.'],
cic_decimator:['Reduces the sample rate by eight using integrators and comb filters.','Send one sample per clock to x. Read y only when valid is high.'],
halfband_filter:['Filters a signal with a symmetric 31-tap halfband response.','Feed samples into x before a factor-of-two rate change. Take the filtered samples from y.'],
iir_average:['Smooths a signal with an exponential average.','Apply a step at x and watch y approach the new level. The default weighting is 1/16.'],
lowpass_iir:['Filters samples with a programmable low-pass response.','Pulse ef with a cutoff word on freq. Hold di for each eight-clock frame.'],
programmable_fir:['Filters data using four parallel coefficient inputs.','Drive k0 through k3 and assert enable with data_in. Read data_out when valid_out is high.'],
serial_fir:['Shares one multiplier across eight filter taps.','Set k0 through k7. Pulse clken once per nine clocks and hold data_in for the frame. Read data_out on valid.'],
da_fir:['Uses table lookups to calculate a filter’s weighted sum.','Connect x to the sample stream. Send an impulse to check the coefficient sequence at y.']},
'Adaptive filters':{
lms_filter:['Adjusts filter weights using the least mean squares algorithm.','Drive x with the source and d with the desired response. Raise enable and inspect the error e over time.'],
nlms_filter:['Scales each weight update by the input energy.','Connect x and the desired signal d. Raise enable and compare e across changes in input level.'],
complex_lms:['Learns a complex response from paired I and Q samples.','Connect x_re and x_im to the input pair. Supply d_re and d_im as targets and raise enable. Inspect both error components.']},
'Transforms and rotation':{
fft_64:['Computes a 64-point fast Fourier transform.','Pulse sync at the start. Drive x_re and x_im with enable high. Read the bin index and output pair when valid is high.'],
cordic_rotator:['Rotates a two-dimensional vector with shift-and-add stages.','Drive x and y together. Encode π radians as 2²³ in angle. Account for the pipeline gain when reading x_out and y_out.'],
cordic_sincos:['Calculates scaled sine and cosine by rotating a vector.','Set x to the amplitude and y to zero. Supply the angle in z. Divide x_out and y_out by the CORDIC gain of about 1.647.']},
'Integer and fixed-point math':{
bcd_converter:['Converts an unsigned byte to three binary-coded decimal digits.','Drive x with 123. The three four-bit fields of y read 1, 2 and 3.'],
booth_multiplier:['Forms a product using radix-4 Booth encoding.','Drive multiplier and multiplicand together. Read the full result from product.'],
csd_multiplier:['Multiplies by −45 using shifts and additions.','Drive x with 2 and check that y is −90.'],
carry_save_adder:['Adds five operands using carry-save stages.','Connect operands a0 through a4. Read total for the final sum or inspect sum_word and carry_word separately.'],
divider_restoring:['Divides unsigned integers and returns the remainder.','Set dividend to 17 and divisor to 5. Read 3 at quotient and 2 at remainder.'],
integer_sqrt:['Finds the integer square root and remainder.','Drive x with 20. The result is root = 4 and remainder = 4.'],
reciprocal_newton:['Approximates a reciprocal using a lookup table and a Newton step.','Normalize b to the interval 1 ≤ b < 2. Read the reciprocal from y with 14 fractional bits.']}
};

const acronyms=new Set(['fir','cic','iir','da','lms','nlms','fft','cordic','bcd','csd','dds','nco','ram','rom','difi','axi']);
const display=id=>id.replaceAll('_',' ').split(' ').map(word=>acronyms.has(word.toLowerCase())?word.toUpperCase():word).join(' ');
const html=s=>String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
const names=ports=>ports.map(p=>p.name).join(', ');
const difi = {
    difi_core: [
        ['Try a loopback', 'Open Modules → difi_core from Home. In Testbench, run `signed_loopback`. It sends a context packet so the receiver knows to expect 12-bit samples. The next packet carries four I/Q pairs.'],
        ['What to look for', 'In Results, open the recording and find the first clock with both `rx_iq_valid` and `iq_ready` high. Read −2048 on `rx_i_sample` and 2047 on `rx_q_sample`. The next pair is (−1, 1). It crosses a 32-bit word boundary, but you still get both components on the same clock.'],
        ['Connect your own stream', 'Set `loopback` low. Send `tx_word` to the network interface and feed received words into `rx_word`. Both paths start at the DIFI header. Handle UDP outside the core. Make sure `rx_stream_id` matches the sender.'],
        ['Export AXI', 'Open the standalone core and choose Export AXI beside Show HDL. Choose TX or RX for a single direction. Choose duplex for both, or the subsystem for AXI4-Lite control. The ZIP includes a register map and Python driver for the subsystem.'],
        ['Throughput', 'The AXI transmitter collects up to 1,024 signed 16-bit pairs through TLAST before sending a frame. It pauses input while sending. A wider packet bus still feeds one 32-bit word per core clock. Honor TREADY even with separate clocks.']
    ],
    difi_rx: [
        ['Read a packet', 'Start with the first DIFI header word, with the first byte in bits 31 to 24. Raise `word_last` on the final word. Tie `meta_ready` high if you do not need the metadata stream.'],
        ['Check the result', 'With 16-bit samples and no stalls, the first pair transfers two clocks after its payload word arrives. The receiver can then deliver a pair every clock. Narrower samples can take several clocks to unpack. Buffer samples until `packet_ok` and discard them on `packet_error`. A sequence gap is reported separately.'],
        ['Try it', 'Run `line_rate` to see consecutive packets. Then run `backpressure` and watch what happens to `word_ready` when the consumer pauses.']
    ],
    difi_tx: [
        ['Send your first packet', 'Keep `word_ready` high. Raise `context_packet` and pulse `start` for one clock. Wait for `busy` to clear before starting a data packet. Use the same stream ID for both.'],
        ['Send samples', 'Run `iq_stream` and inspect the first payload word. The upper 16 bits hold I and the lower 16 bits hold Q. Use difi_core if you need a different packet length.']
    ],
    difi_pack: [
        ['Example', 'Two 12-bit pairs occupy 48 bits. The first 32-bit word contains one pair and the first eight bits of the second I sample. The last word carries the remaining 16 bits followed by 16 zero bits. Run `widths` to compare packing across sample sizes. In `stalls`, watch how the packed word and its padding count hold steady until the next transfer.']
    ],
    difi_time: [
        ['Example', 'At 3 MHz, set `period_ps` to 333333 and `remainder` to 1000000. Leave `sample_count` low. After three advances the timestamp has moved by exactly 1000000 ps. Run `drift` to check the accumulated time.']
    ],
    difi_framer: [
        ['Example', 'For a Basic data packet with three payload words, set both class codes to zero and `packet_words` to 10. Select UTC with `tsi` = 1 and picoseconds with `tsf` = 2. Run `packet_classes` to see which headers the framer accepts.']
    ],
    difi_axil: [
        ['Send a packet', 'Use aligned 32-bit writes with all byte strobes high. Poll bit 1 of the status register before each body write. Run `send` for a complete transaction. This transmitter has a different register map from the duplex AXI subsystem.']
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
    context_valid:'The receiver has a valid context.', bit_depth:'Bits per signed component, from 4 to 16.',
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
    const timing=latency?.kind==='fixed' ? (latency.value===0?'The output changes in the same clock as the input.':'Latency in clocks: '+latency.value) : id==='delay'?'The Delay setting determines how many enabled clocks a sample spends in the block.':doc.timing;
    const extra=(difi[id]??[]).map(([h,p])=>section(h,paragraph(p))).join('');
    const sample=id==='delay' ? section('Example',paragraph('Set Delay to 2 and Initial Value to 0. Step through the input in Vectors.')+table(['Clock','Input','Output'],[[0,10,0],[1,20,0],[2,30,10],[3,40,20]])) : '';
    const flow=difi[id] && id!=='difi_time' ? section('Timing',paragraph('A transfer happens when valid and ready are both high on the same clock. While ready is low, keep valid high and hold the data and last flag steady.')) : '';
    const tests=modules.get(id)?.tests?.map(t=>t.name)??[];
    const formula=(/`([^`]+)`/.exec(doc.algorithm??'')?.[1]??'');
    const picture=blockPicture({id,title:name,
        inputs:item.inputPorts.map(p=>({name:p.name,caption:module?type(p):''})),
        outputs:item.outputPorts.map(p=>({name:p.name,caption:module?type(p):''})),
        formula:formula.includes('=')&&formula.length<=40?formula:'',
        footer:latency?.kind==='fixed'?(latency.value===0?'Combinational':latency.value+' clock'+(latency.value===1?'':'s')):''});
    articles.push('<article class="flow-ref" id="'+id+'"><small>'+html(category)+' / '+html(id)+'</small><h1>'+html(name)+'</h1>'+paragraph(purpose)+'<figure class="block-figure">'+picture+'</figure>'+section('How to use it',paragraph(use.replace(/\b[a-z]+_[a-z_0-9]+\b|\bloopback\b/g,word=>'`'+word+'`')))+extra+sample+flow+
        section('How it works',paragraph(doc.how||doc.algorithm))+section('Timing',paragraph(timing))+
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
<div class="usage"><p>${html(use)}</p>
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
