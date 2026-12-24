import {DualRAM} from '../flow-hdl/src/containers/DualRAM.ts'
import {TrueDualRAM} from '../flow-hdl/src/containers/TrueDualRAM.ts'
import {MuxN} from '../flow-hdl/src/containers/MuxN.ts'
import {rebuildPorts} from '../flow-hdl/src/lib/PortRebuilder.ts'
import {isDiscoverableBlock} from '../flow-hdl/src/lib/LibraryOrganization.ts'

import {Module} from '../flow-hdl/src/containers/Module.ts'
import {prepareLibraryReplacement} from '../flow-hdl/src/lib/LibraryRegeneration.ts'
import {defaultWirePoints,simplifyWirePoints,sameRow} from '../flow-hdl/src/lib/WireRouting.ts'
import {matchesEditorUrl} from '../flow-hdl/electron/editorUrl.ts'
import {portDisplayName,moduleLatencyLabel} from '../flow-hdl/src/lib/BlockPresentation.ts'
import {placeGeneratedGraph} from '../flow-hdl/src/lib/GeneratedLayout.ts'
import {createFlowProject,parseFlowDocument} from '../flow-hdl/src/lib/FlowFormat.ts'
import {indexProbes, wirePins, inspectSignal} from '../flow-hdl/src/lib/SignalInspection.ts'
import {sanitizeIdentifier} from '../flow-hdl/src/lib/SignalNames.ts'
import {InPort} from '../flow-hdl/src/containers/InPort.ts'
import {PathAccess} from '../flow-hdl/electron/pathAccess.ts'
import {symlink} from 'node:fs/promises'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {mkdtemp,readFile,readdir,writeFile,rm,mkdir,realpath} from 'node:fs/promises'
import {join,dirname} from 'node:path'
import {tmpdir} from 'node:os'
import {createExampleProject,saveProjectRun} from '../flow-hdl/electron/projectWorkspace.ts'
import {readSavedRun,listSavedRuns} from '../flow-hdl/electron/savedRuns.ts'
import {generatedDirectory} from '../flow-hdl/src/lib/ProjectPaths.ts'
import {signalOf} from '../flow-hdl/src/lib/SignalType.ts'
import {compileStimulus} from '../flow-hdl/src/lib/SimulationInputs.ts'

const root=await realpath(await mkdtemp(join(tmpdir(),'flow-storage-')))
const installed = new URL('file:///C:/Users/RUNNER%7E1/Flow%20HDL/resources/app.asar/dist/index.html')
const loaded = installed.href.replace('%7E','~')
assert.ok(matchesEditorUrl(loaded+'#editor',installed))
for (const url of ['about:blank', loaded+'?other', loaded+'.bak', loaded.replace('~','%257E'),
                   loaded.replace('file:///', 'file://another-host/'), loaded.replace('dist/', 'other/'),
                   loaded.replace('dist/', 'dist%2F'), 'not a URL']) {
    assert.equal(matchesEditorUrl(url,installed),false)
}
assert.ok(matchesEditorUrl('http://localhost:5173/#editor',new URL('http://localhost:5173/')))
assert.equal(matchesEditorUrl('http://localhost:5174/',new URL('http://localhost:5173/')),false)
const startedAt=new Date().toISOString()
function files(id,name,source) {
    const meta={gitHash:null,startedAt,durationMs:1,clocks:1,status:'pass',metrics:{},
        scriptHash:createHash('sha256').update(source).digest('hex'),designHash:'a'.repeat(64)}
    const manifest={format:'flow-script-run',formatVersion:1,test:{id,name},meta,
        createdAt:startedAt,files:['sim.py','results.json']}
    return {'manifest.json':JSON.stringify(manifest),'sim.py':source,'results.json':'{}'}
}
const generated = {
    nodes:['x','delay','adder'].map(id=>({id,position:{x:0,y:0},data:{inputPorts:[],outputPorts:[]}})),
    edges:[{source:'x',target:'adder'},{source:'adder',target:'delay'},{source:'delay',target:'adder'}]
}
placeGeneratedGraph(generated)
assert.equal(new Set(generated.nodes.map(n=>JSON.stringify(n.position))).size,3)
generated.nodes[1].position = {x:15,y:23}
const edited = structuredClone(generated)
placeGeneratedGraph(generated)
assert.deepEqual(generated,edited)
const input = new InPort()
input.update({combinatorial:false})
assert.equal(input.combinatorial,false)
assert.equal(sanitizeIdentifier('a🧪b'),'a_b')
for (const version of [0,1]) {
    const original = {name:'legacy',graph:{nodes:[{id:'input',data:input}],edges:[]},
        ...(version ? {format:'flow-project', formatVersion:version} : {})}
    const migrated = parseFlowDocument(JSON.stringify(original))
    assert.equal(migrated.migratedFrom, version)
    const reopened = parseFlowDocument(JSON.stringify(migrated.document))
    assert.deepEqual(reopened.document,migrated.document)
    assert.ok(reopened.document.graph.nodes[0].data.outputPorts[0].signal)
}
for (const [file, label] of [['fft_64','133 enabled clk'],['lms_filter','1 enabled clk'],['reciprocal_newton','1 clk']]) {
    const data = JSON.parse(await readFile(new URL('../flow-hdl/public/coreModules/'+file+'.json',import.meta.url)))
    const project = {format:'flow-project',formatVersion:2,name:'pipeline',
        graph:{nodes:[{id:'dut',data}],edges:[]}}
    const saved = parseFlowDocument(JSON.stringify(project)).document
    const reopened = parseFlowDocument(JSON.stringify(saved)).document.graph.nodes[0].data
    assert.equal(moduleLatencyLabel(reopened),label)
    reopened.libraryLink.state = 'detached'
    assert.equal(moduleLatencyLabel(reopened),undefined)
}
const translator = parseFlowDocument(await readFile(new URL('../site/media/frequency_translator.flow',import.meta.url),'utf8')).document
const oscillator = translator.graph.nodes.find(node=>node.id==='nco').data
assert.equal(moduleLatencyLabel(oscillator),'phase 3 · tuning 4 clk')
const probes = ['_re_0','_im_0','_re_1','_im_1'].map((suffix,i)=>({
    nodePath:['parent','unit'],direction:'output',portId:'data',physicalHandle:'data'+suffix,runtimeName:'custom__'+(2+i)
}))
const pins = wirePins(indexProbes(probes),['parent'],{id:'unit',data:{}},'data')
assert.equal(inspectSignal(pins,{signal:signalOf({widthValue:8,signed:true,dataType:'complex',parallelization:2})},
    {custom__2:1,custom__3:-2,custom__4:3,custom__5:4}).raw,'[1-2j, 3+4j]')
try {
    const project=await createExampleProject(root,'example',JSON.stringify({format:'flow-project',formatVersion:2,graph:{}}))
    const access = new PathAccess()
    assert.throws(()=>access.check(project))
    access.file(project)
    assert.equal(access.check(join(dirname(project),'hdl','top.v')),join(dirname(project),'hdl','top.v'))
    assert.throws(()=>access.check(join(dirname(project),'..','outside')))
    await symlink(root,join(dirname(project),'outside'),'junction')
    assert.throws(()=>access.check(join(dirname(project),'outside','new.txt')))
    const sim=join(dirname(project),'sim')
    assert.deepEqual(await readdir(generatedDirectory(project)),[])
    assert.equal(generatedDirectory('C:\\demo\\test.flow',true),'C:/demo/generated')
    const save=(id,name,source)=>saveProjectRun(project,id,files(id,name,source))
    const current=await save('one','phase','first')
    assert.equal(current,join(sim,'phase','results'))
    assert.equal(await save('one','phase','second'),current)
    assert.deepEqual((await readdir(sim)).sort(),['meta.json','phase'])
    assert.equal((await readSavedRun(current))['sim.py'],'second')
    assert.equal(await readFile(join(sim,'phase','phase.py'),'utf8'),'second')
    const renamed=await save('one','rotate','third')
    assert.deepEqual((await readdir(sim)).sort(),['meta.json','rotate'])
    await writeFile(join(renamed,'results.json'),'edited')
    const latest=await save('one','rotate','fourth')
    assert.equal(latest,join(sim,'rotate_2','results'))
    assert.equal(await readFile(join(renamed,'results.json'),'utf8'),'edited')
    assert.deepEqual((await listSavedRuns(project)).map(row=>row.path),[latest])
    const legacy=join(sim,'old','runs','run-123456')
    await mkdir(legacy,{recursive:true})
    for (const [name,data] of Object.entries(files('old','old','original'))) await writeFile(join(legacy,name),data)
    assert.equal((await listSavedRuns(project)).length,2)
    await Promise.all([save('old','old','new'),save('two','rotate','second test'),save('three','../bad','safe'),save('four','CON','reserved')])
    assert.equal((await listSavedRuns(project)).length,5)
    assert.equal((await readSavedRun(legacy))['sim.py'],'original')
    assert.deepEqual((await readdir(sim)).sort(),['_CON','_bad','meta.json','old','old_2','rotate','rotate_2','rotate_3'])
    console.log('Workspace storage checks passed')
} finally {
    await rm(root,{recursive:true,force:true})
}

// Consecutive router segments share the full label width up to the next bend.
assert.deepEqual(simplifyWirePoints([{x:0,y:5},{x:50,y:5},{x:150,y:5},{x:150,y:60}]),
    [{x:0,y:5},{x:150,y:5},{x:150,y:60}])

const nearLevel=defaultWirePoints({x:0,y:100.001},{x:200,y:100})
assert.equal(nearLevel.length,2)
assert(sameRow(nearLevel[0],nearLevel[1]))
assert(!sameRow({x:0,y:100},{x:0,y:101}))

for(const mode of ['stop','rollover']){
    const config=JSON.parse(await readFile(new URL('../flow-hdl/public/coreModules/'+mode+'_counter.json',import.meta.url)))
    const data=new Module(config)
    const handle=data.outputPorts.find(p=>p.name==='count').id
    const graph={nodes:[{id:'counter',data,position:{x:0,y:0}}],edges:[]}
    const wider=structuredClone(config)
    wider.libraryLink.generator.parameters.width=8
    const port=wider.graph.nodes.find(n=>n.id==='count').data.inputPorts[0]
    port.signal.type.scalar.width=8
    const next=prepareLibraryReplacement(graph,'counter',wider,{...config.libraryLink.generator,resizable:['count']}).graph
    const saved=parseFlowDocument(JSON.stringify({format:'flow-project',formatVersion:2,name:'counter_test',graph:next})).document
    assert.equal(saved.graph.nodes[0].data.outputPorts.find(p=>p.id===handle).signal.type.scalar.width,8)
    assert.equal(data.outputPorts.find(p=>p.id===handle).signal.type.scalar.width,2)
}

for (const [memory,inputs,outputs] of [
    [new DualRAM(), ['wr_addr','din','read_addr','wr_en'], ['dout','wr_dout']],
    [new TrueDualRAM(), ['addr_a','din_a','addr_b','din_b','wr_en_a','wr_en_b'], ['dout_a','dout_b','collision']]
]) {
    const ram = JSON.parse(JSON.stringify(memory))
    assert.deepEqual(ram.inputPorts.map((p,i)=>portDisplayName(ram.id,p,'input',i)),inputs)
    assert.deepEqual(ram.outputPorts.map((p,i)=>portDisplayName(ram.id,p,'output',i)),outputs)
    assert.equal(portDisplayName(ram.id,{...ram.inputPorts[0],name:'custom'},'input',0),'custom')
}
assert.deepEqual(['mux2','muxN','multiportSwitch'].filter(isDiscoverableBlock),['muxN'])
const mux = new MuxN()
for (let n=2;n<=16;n++) {
    const ports = rebuildPorts(mux.id,[{id:'numInputs',value:n}],mux.inputPorts,mux.outputPorts).inputPorts
    assert.equal(ports.length,n+1)
    assert.equal(ports[0].signal.type.scalar.width,Math.ceil(Math.log2(n)))
    assert.equal(ports[n].id,'din_'+(n-1))
}

// With fraction bits below zero, one raw step is more than one: 12 in fixdt(1,8,-1) is stored as 6.
{
    const port = {signal: signalOf({widthValue: 8, signed: true, dataType: 'fixed', fractionBits: -1})}
    assert.equal(inspectSignal('x', port, {x: 6}).interpreted, '12')
    assert.equal(inspectSignal('x', port, {x: '-6'}).interpreted, '-12')
    const wide = {signal: signalOf({widthValue: 80, signed: true, dataType: 'fixed', fractionBits: -3})}
    assert.equal(inspectSignal('x', wide, {x: '9007199254740993'}).interpreted, '72057594037927944')
    const typed = compileStimulus([{signalName: 'x', label: 'x', width: 8, signed: true, fractionBits: -1}], {x: '12, -12, 13, 15'}, true)
    assert.deepEqual(typed.vectors.x, [6, -6, 6, 8]) // Halves go to the even neighbour, as in the Python client.
    // This number cannot be read exactly, although its raw integer would be small enough.
    assert.match(compileStimulus([{signalName: 'x', label: 'x', width: 60, signed: true, fractionBits: -3}],
        {x: '18014398509481995'}, true).errors.x, /exact integer range/)
}

// The editor refuses what the compiler rejects. Dropping it would make the saved design valid with another meaning.
{
    const saved = createFlowProject('p', [{id: 'x', type: 'defaultNode', position: {x: 0, y: 0}, data: {id: 'inPort', name: 'x', params: [], inputPorts: [],
        outputPorts: [{id: 'dout_0', name: 'dout_0', signal: signalOf({widthValue: 8, signed: true})}]}}], [])
    const change = edit => {
        const copy = structuredClone(saved)
        edit(copy, copy.graph.nodes[0].data)
        return () => parseFlowDocument(JSON.stringify(copy))
    }
    const signal = data => data.outputPorts[0].signal
    change(() => {})()
    change(file => { delete file.clocking })()
    change(file => { file.clocking.domains[0] = {reset: {polarity: 'active_high', mode: 'synchronous'}, edge: 'rising', id: 'sync'} })()
    for (const [edit, message] of [
        [file => { file.clocking.domains[0].edge = 'falling' }, /rising-edge/],
        [file => { file.clocking.domains.push(file.clocking.domains[0]) }, /rising-edge/],
        [file => { file.clocking.domains[0].frequency = 1 }, /rising-edge/],
        [(_, data) => { signal(data).type.scalar.fractionWidth = 1.5 }, /Block "x": .*'fractionWidth' in the scalar/],
        [(_, data) => { signal(data).type.scalar = {kind: 'fixed', signed: true, width: 8, fractionWidth: 1.5} }, /fractionWidth must be an integer/],
        [(_, data) => { signal(data).type.scalar.kind = 'toString' }, /Signal kind/],
        [(_, data) => { signal(data).type.overflow = 'wrap' }, /'overflow' in the type/],
        [(_, data) => { signal(data).timing.clockDomain = 'fast' }, /'clockDomain' in the timing/],
        [(_, data) => { delete signal(data).type.complexity }, /complexity/],
        [(_, data) => { signal(data).type.shape = [3] }, /Vector/],
        // Fields from before 0.8 win over a descriptor, but do not hide what is wrong in it.
        [(_, data) => { Object.assign(data.outputPorts[0], {widthValue: 8, signed: true, parallelization: 1, dataType: 'int', fractionBits: 0})
            signal(data).domain = 'fast' }, /'domain' in the signal/],
        [(_, data) => { data.inputPorts = 'none' }, /inputPorts must be an array/],
    ]) assert.throws(change(edit), message)
}
