import {execFileSync} from 'node:child_process'
import {portFormat} from '../flow-hdl/src/lib/SignalType.ts';
import {fileURLToPath} from 'node:url'
import {join} from 'node:path'
import assert from 'node:assert/strict'
import {Module} from '../flow-hdl/src/containers/Module.ts'
import {prepareLibraryReplacement,validateLibraryReplacement} from '../flow-hdl/src/lib/LibraryRegeneration.ts'
import {primitiveCatalog} from '../flow-hdl/src/lib/PrimitiveCatalog.ts'
import {getBlockContract} from '../flow-hdl/src/lib/BlockContracts.ts'
import {parseFlowDocument,createFlowProject} from '../flow-hdl/src/lib/FlowFormat.ts'

for (const [id,Ctor] of primitiveCatalog) {
    assert.ok(getBlockContract(id))
    assert.equal(new Ctor().id,id)
    assert.notEqual(new Ctor().outputPorts,new Ctor().outputPorts)
}
const root=fileURLToPath(new URL('../flow-build/',import.meta.url))
const python=join(root,'.venv',process.platform==='win32'?'Scripts/python.exe':'bin/python')
const fixtures=JSON.parse(execFileSync(python,['-B','-c',`
import json
from flow_compiler.library_generators import expand_library,generator_catalog
def generate(name, width):
    return expand_library(dict(generatorId=name,generatorVersion="1.0.0",parameters=dict(width=width)))['module']
print(json.dumps([[generate(g['id'],4),generate(g['id'],8),g] for g in generator_catalog()
                  if g['id'] in ['flow.stop_counter','flow.rollover_counter','flow.boxcar']]))
`],{cwd:join(root,'flowbuild'),encoding:'utf8'}))
assert.equal(fixtures.length,3)
for (const [old,next,policy] of fixtures) {
    const node={id:'instance',position:{x:0,y:0},data:new Module(old)}
    const port=node.data.outputPorts[0]
    const wire={id:'line',source:'instance',sourceHandle:port.id,target:'output',targetHandle:'din_0'}
    const parent={nodes:[node],edges:[wire]}
    const before=JSON.stringify(parent)
    const replacement=prepareLibraryReplacement(parent,node.id,next,policy)
    assert.equal(portFormat(replacement.graph.nodes[0].data.outputPorts[0]).widthValue,portFormat(port).widthValue+4)
    assert.deepEqual(replacement.graph.edges,[wire])
    assert.ok(replacement.resized.some(p=>p.name===port.name && p.connections===1))
    await assert.rejects(validateLibraryReplacement(replacement,async()=>{throw Error('Mismatched parent width')},()=>parent),/Mismatched/)
    await assert.rejects(validateLibraryReplacement(replacement,async()=>{},()=>({...parent,edges:[]})),/Graph changed/)
    assert.equal(JSON.stringify(parent),before)
    const doc=createFlowProject('design',replacement.graph.nodes,replacement.graph.edges)
    const saved=parseFlowDocument(JSON.stringify(doc)).document
    assert.equal(saved.graph.nodes[0].data.outputPorts[0].id,wire.sourceHandle)
    assert.equal(portFormat(saved.graph.nodes[0].data.outputPorts[0]).widthValue,portFormat(port).widthValue+4)
    assert.throws(()=>prepareLibraryReplacement(parent,node.id,next,{...policy,resizable:[]}),/interface/)
    const lost=structuredClone(next)
    lost.graph.nodes=lost.graph.nodes.filter(n=>n.data.id!=='outPort')
    assert.throws(()=>prepareLibraryReplacement(parent,node.id,lost,policy),/interface/)
}
console.log('Primitive catalog and boundary resizing checks passed')
