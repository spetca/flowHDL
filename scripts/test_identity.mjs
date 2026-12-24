import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {parseFlowDocument,createFlowProject} from '../flow-hdl/src/lib/FlowFormat.ts'
import {getFlowGraphJson} from '../flow-hdl/src/lib/ModuleGeneration.ts'
import {captureDesignKey,parseScriptCaptures} from '../flow-hdl/src/lib/ScriptCapture.ts'
import {designDigest} from '../flow-hdl/src/lib/RtlTrace.ts'
import {synthesisSnapshot} from '../flow-hdl/src/lib/SynthesisSnapshot.ts'

const saved07 = readFileSync(new URL('../site/media/frequency_translator.flow',import.meta.url),'utf8') // From before 0.8
const source = parseFlowDocument(saved07).document
const make = graph=>getFlowGraphJson(source.name,graph.nodes,graph.edges)
const baseline = make(source.graph)
const oldFields = ['widthValue','signed','parallelization','dataType','fractionBits']
const portsOf = graph => graph.nodes.flatMap(({data}) => [...data.inputPorts,...data.outputPorts,...(data.graph ? portsOf(data.graph) : [])])
const statesFormat = port => oldFields.some(key => key in port)
assert.ok(portsOf(JSON.parse(saved07).graph).every(statesFormat))
assert.ok(!portsOf(source.graph).some(statesFormat) && !portsOf(baseline.graph).some(statesFormat))
const reread = change => {
    const document = JSON.parse(saved07)
    portsOf(document.graph).forEach(change)
    return captureDesignKey(make(parseFlowDocument(JSON.stringify(document)).document.graph))
}
assert.equal(reread(port=>{for (const key of oldFields) delete port[key]}),captureDesignKey(baseline))
assert.equal(reread(port=>{delete port.signal}),captureDesignKey(baseline))
// In such a file the fields win, because its editor wrote them.
assert.equal(reread(port=>{port.signal=structuredClone(source.graph.nodes[0].data.outputPorts[0].signal)}),captureDesignKey(baseline))
assert.notEqual(reread(port=>{port.widthValue++}),captureDesignKey(baseline))
const [capture] = parseScriptCaptures([{id:'run-1',clocks:1,sequential:true,designRevision:'',signals:{},module:{...baseline,graph:JSON.parse(saved07).graph}}])
assert.equal(capture.designKey,captureDesignKey(baseline),'A saved run no longer matches its design')
// Identities that 0.7.3 wrote into saved results, reports and exported folders.
assert.equal(await designDigest(captureDesignKey(baseline)),'76bab2910330d792f28d576e8f2d416274975c8c4aa7ab88c97321d40f890eee')
const shipped = parseFlowDocument(readFileSync(new URL('../flow-hdl/public/coreModules/cic_decimator.json',import.meta.url),'utf8')).document
assert.equal(await designDigest(captureDesignKey(getFlowGraphJson(shipped.name,shipped.graph.nodes,shipped.graph.edges))),
    'c8d1f8b6e2abcb971e1a8949c810d9ac4130602cff03f9a95e5cbad87b23c9d5')
for (const [field,value] of [['widthValue','12'],['widthValue',null],['signed',1],['dataType','bool'],['parallelization',null],['fractionBits','0']]) {
    assert.throws(()=>reread(port=>{port[field]=value}),new RegExp(`invalid ${field}`))
}
assert.throws(()=>reread(port=>{port.signal={}}),/signal descriptor requires/)
for (const broken of [{},{type:{scalar:{kind:'integer',width:8},shape:[]},timing:{samplesPerCycle:1}}]) {
    assert.throws(()=>reread(port=>{for (const key of oldFields) delete port[key]; port.signal=broken; port.widthValue=8}),/signal descriptor requires|complexity must be/)
}
const graph = structuredClone(source.graph)
const inner = graph.nodes.find(n=>n.data.graph).data.graph
for (const current of [graph,inner]) {
    current.nodes[0].position.x+=9
    current.nodes[0].selected=true
    current.nodes[0].data._debug='value'
    current.edges[0].data={...current.edges[0].data,centerX:52,centerY:80,
        _route:[{x:5,y:6}],wireHint:'a value',portWidth:8,signalNonzero:true}
    current.edges[0].label='recorded'
}
const actual = make(graph)
assert.equal(captureDesignKey(actual)===captureDesignKey(baseline),true,'Decorations changed capture identity')
assert.equal(synthesisSnapshot(actual)===synthesisSnapshot(baseline),true,'Placement changed synthesis identity')
const saved = createFlowProject(source.name,graph.nodes,graph.edges,{tests:source.tests})
const reopened = parseFlowDocument(JSON.stringify(saved)).document
assert.deepEqual(reopened.tests,source.tests)
for (const current of [reopened.graph,reopened.graph.nodes.find(n=>n.data.graph).data.graph]) {
    assert.equal(current.edges[0].data.centerX,52)
    assert.equal(current.edges[0].data.wireHint,undefined)
    assert.equal(current.edges[0].label,undefined)
    assert.deepEqual(current.edges[0].data._route,[{x:5,y:6}])
}
assert.deepEqual(reopened.graph.nodes[0].position,graph.nodes[0].position)
assert.equal(captureDesignKey(make(reopened.graph))===captureDesignKey(baseline),true)
for(const edit of [
    g=>g.edges[0].data.wireName='new_label',
    g=>g.nodes.find(n=>n.data.graph).data.graph.nodes[0].data.name='nested',
    g=>g.nodes[0].data.params.push({id:'gain',value:4}),
    g=>g.edges[0].targetHandle='other',
    g=>g.nodes[0].data.outputPorts[0].signal.type.scalar.width++,
]) {
    const modified=structuredClone(graph)
    edit(modified)
    const changed=make(modified)
    assert.ok(captureDesignKey(changed)!==captureDesignKey(baseline))
    assert.ok(synthesisSnapshot(changed)!==synthesisSnapshot(baseline))
}
console.log('Project layout, design identity and nested changes passed')

const {sameBuild}=await import('../flow-hdl/src/lib/Cosimulation.ts')
const inventory={compiler:'1'.repeat(64),tools:{icarus:'2'.repeat(64)}}
const check={simulator:'icarus',build:{compiler:inventory.compiler,tool:inventory.tools.icarus,files:{'test.v':'3'.repeat(64)}}}
assert.ok(sameBuild(check,inventory))
assert.ok(!sameBuild({...check,build:undefined},inventory))
assert.ok(!sameBuild(check,{...inventory,compiler:'4'.repeat(64)}))
assert.ok(!sameBuild(check,{...inventory,tools:{icarus:'4'.repeat(64)}}))
assert.ok(!sameBuild({...check,build:{...check.build,files:{}}},inventory))
console.log('RTL build freshness passed')
