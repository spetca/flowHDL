import assert from 'node:assert/strict';
import {plotCapturedProbes} from '../flow-hdl/src/lib/NativePlots.ts';
import {parseStimulusVector} from '../flow-hdl/src/lib/StimulusVector.ts';
import {compileStimulus, deriveSimulationInputs} from '../flow-hdl/src/lib/SimulationInputs.ts';
import {visibleSignalsAt} from '../flow-hdl/src/lib/SignalNames.ts';
import {terminalSignals} from '../flow-hdl/src/lib/TerminalSignals.ts';
import {StepHistory, formatSample, sampleRange, traceRow} from '../flow-hdl/src/lib/SimulationTrace.ts';
import {signalOf} from '../flow-hdl/src/lib/SignalType.ts';

assert.deepEqual(parseStimulusVector('0.25,0.75,-0.25,-0.75', 2, true).values, [0,2,0,-2]);
const inputs = [{label:'x', signalName:'x', width:8, signed:false}];
assert.ok(compileStimulus(inputs, {x:'1.25'}).errors.x);
assert.ok(compileStimulus(inputs, {x:'256'}).errors.x);
assert.deepEqual(compileStimulus(inputs, {x:'255'}).vectors.x, [255]);
const imported = {id:'3 in',data:{id:'inPort',outputPorts:[{id:'dout_0',signal:signalOf({widthValue:8,signed:true,dataType:'complex',parallelization:2})}]}};
assert.deepEqual(deriveSimulationInputs([imported], []).map(i=>i.realSignalName), ['_3_in_re_0','_3_in_re_1']);

const history = new StepHistory();
const metadata = {samplePhase:'pre_edge', probeManifest: ['x','y'].map(id => ({id,runtimeName:id}))};
const sample = x => ({signals:{x:String(x), y:String(x+1)}});
const first = history.append([sample(11)],metadata);
const second = history.append([sample(12)],metadata);
assert.deepEqual(plotCapturedProbes(second,['x'],'raw').series[0].data,[11,12]);
const third = history.append([sample(13)],metadata);
assert.deepEqual(plotCapturedProbes(third,['y'],'raw').series[0].data,[12,13,14]);
assert.deepEqual(third.signals.x, ['11','12','13']);
assert.deepEqual(first.signals.x, ['11']);
assert.throws(() => plotCapturedProbes({...third, signals:{y:['1']}}, ['x'], 'raw'), /No captured samples/);
assert.equal(formatSample('9007199254740993','hex'), '20000000000001');
assert.equal(formatSample('-9007199254740993','bin'), '-'+(9007199254740993n).toString(2));
assert.deepEqual(sampleRange(['9007199254740993','9007199254740992']), ['9007199254740992','9007199254740993']);

// Replaying an exact sample must retain its physical identity and leave the trace intact.
const recording = {'child.hidden':['1','2'], 'child.out':['1','2'], x:['9007199254740993','-1']};
const probes = [{runtimeName:'child.hidden',aliasName:'child.out'}, {runtimeName:'x'}];
const row = traceRow(recording,0);
assert.equal(row.x,'9007199254740993');
assert.deepEqual(Object.keys(visibleSignalsAt(row,probes,null)),['x','child.out']);
assert.deepEqual(Object.keys(visibleSignalsAt(row,probes,'child.')),['out']);
assert.equal(visibleSignalsAt(recording,probes,'child.').out[1],'2');
const recent = terminalSignals({kind:'diagram'},null,{...third,firstSample:10000},[],'',1);
assert.equal(JSON.parse(recent.serialize()).captures[0].cursor,10001);
