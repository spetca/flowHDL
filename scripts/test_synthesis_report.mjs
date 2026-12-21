import assert from 'node:assert/strict'
import {clockEstimate, parseSynthesisReport} from '../flow-hdl/src/lib/SynthesisReport.ts'

const base = {
    format:'flow-utilization', formatVersion:1, target:'xc7', device:'xc7k480tffg1156-2',
    sourceFingerprint:'sha256:'+'1'.repeat(64), clockMHz:125, toolVersion:'yosys',
    resources:{logicLUTs:5,flipFlops:2,DSP48:0,blockRAM18Equivalents:0},
    cells:{}, warnings:[], log:'', unmappedMemoryCells:0
}
const routed = {...base, device:'LFE5U-85F-6CABGA381', toolVersion:'nextpnr',
    timing:{fmaxMHz:100,slackNs:-2}}
const estimate = clockEstimate(base,routed,'ecp5')
const load = extra => parseSynthesisReport(JSON.stringify({...base,...extra})).report
assert.deepEqual(load({clockEstimate:estimate}).clockEstimate,estimate)
assert.equal(load({}).clockEstimate,undefined)
assert.throws(()=>load({clockEstimate:{...estimate,device:base.device}}))
assert.throws(()=>load({clockEstimate:{...estimate,slackNs:2}}))
assert.throws(()=>clockEstimate(base,routed,'vivado'))
assert.throws(()=>clockEstimate(base,base,'vivado'))
assert.throws(()=>clockEstimate(base,{...routed,sourceFingerprint:'other'},'ecp5'))
assert.throws(()=>clockEstimate(base,{...routed,clockMHz:240},'ecp5'))
assert.equal(clockEstimate(base,{...routed,device:base.device},'vivado').fmaxMHz,100)
const custom = {target:'vivado',device:'xczu7ev-ffvc1156-2-e',resources:{logicLUTs:97,URAM:0},
    utilizationText:'| CLB LUTs | 97 |',capacity:{logicLUTs:230400}}
assert.equal(load(custom).capacity.logicLUTs,230400)
assert.throws(()=>load({...custom,resources:{URAM:-1}}))
