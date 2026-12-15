// node --experimental-strip-types scripts/site-library.mjs [--check]
import {readFileSync,writeFileSync,readdirSync,existsSync} from 'node:fs';
import assert from 'node:assert/strict';
import {isDiscoverableBlock,isStandardModule} from '../flow-hdl/src/lib/LibraryOrganization.ts';
import {Module} from '../flow-hdl/src/containers/Module.ts';
const root=new URL('../',import.meta.url);
const read=file=>readFileSync(new URL(file,root),'utf8');
const contracts=JSON.parse(read('schemas/block-contracts.v1.json')).blocks;
const catalog=new Map();
const source=read('flow-hdl/src/hooks/controls/BlockHooks.ts');
for(const [,name] of source.matchAll(/addBlock\((\w+), true\)/g)){
    const path=new URL('flow-hdl/src/containers/'+name+'.ts',root);
    const defs=await import(existsSync(path)?path:'../flow-hdl/src/containers/SignalRouting.ts');
    const block=new defs[name]();
    if(isDiscoverableBlock(block.id)) catalog.set(block.id,block);
}
const folder='flow-hdl/public/coreModules/';
const aliases={nco_complex:'NCO · tuning word to complex',phase_to_complex:'Phase → complex',nco_address:'Phase address decoder'};
for(const file of readdirSync(new URL(folder,root)).filter(f=>f.endsWith('.json'))){
    const config=JSON.parse(read(folder+file));
    if(isStandardModule(config.id)) catalog.set(config.id,new Module(config));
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

const html=s=>String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
const names=ports=>ports.map(p=>p.name).join(', ');
const used=new Set();
const categories=Object.entries(guide).map(([title,entries])=>{
    const rows=Object.entries(entries).map(([id,[purpose,use]])=>{
        const item=catalog.get(id);
        assert(item && !used.has(id) && purpose && use,id);
        used.add(id);
        const name=aliases[id]??item.name.replaceAll('_',' ');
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
<a href="#${id}" aria-label="Link to ${html(name)}">Permalink</a></div></details>`;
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
