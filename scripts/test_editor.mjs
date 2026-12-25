// Exercise App's real React state, history and IPC orchestration without Electron or a network.
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {createRequire, registerHooks} from 'node:module'
import {readFileSync} from 'node:fs'
import {setTimeout as delay} from 'node:timers/promises'

const fromEditor = createRequire(new URL('../flow-hdl/package.json', import.meta.url))
const React = fromEditor('react')
const {act} = React
const {createRoot} = fromEditor('react-dom/client')
const ts = fromEditor('typescript')
const src = new URL('../flow-hdl/src/', import.meta.url)
const translator = readFileSync(new URL('../site/media/frequency_translator.flow', import.meta.url), 'utf8')

// Only the leaf panels are stubs. Their props expose exactly the callbacks a user invokes.
const panels = globalThis.editorPanels = {}
registerHooks({
    resolve(name, context, next) {
        if (name === 'reactflow' && context.parentURL === import.meta.url) {
            return next(name, {...context, parentURL:src+'App.tsx'})
        }
        if (context.parentURL === src+'components/layout/CenterPane.tsx' && name.endsWith('.tsx')) {
            const mock = 'export default ()=>null; export const useTheme=()=>({theme:"dark"}), PaneDivider=()=>null, BreadCrumbs=()=>null'
            return {url:'data:text/javascript,'+encodeURIComponent(mock), shortCircuit:true}
        }
        if (name === 'virtual:example-layouts') return {url:'data:text/javascript,export default []', shortCircuit:true}
        if (context.parentURL === src+'App.tsx' && name.startsWith('./components/') && name.endsWith('.tsx')) {
            const key = name.split('/').pop().split('.')[0]
            return {url:'data:text/javascript,export default p=>{globalThis.editorPanels.'+key+'=p;return null}',shortCircuit:true}
        }
        return next(name, context)
    },
    load(url, context, next) {
        if (!url.startsWith(src.href) || !/\.tsx?$/.test(url)) return next(url, context)
        const {outputText} = ts.transpileModule(readFileSync(new URL(url),'utf8').replaceAll('import.meta.env.', '({}).'), {
            fileName:url, compilerOptions:{module:ts.ModuleKind.ESNext, target:ts.ScriptTarget.ES2022, jsx:ts.JsxEmit.ReactJSX}
        })
        return {format:'module', source:outputText, shortCircuit:true}
    }
})

const {default:App} = await import(src+'App.tsx')
const {createHash} = await import('node:crypto')
const {emitter} = await import(src+'events/Emitter.ts')
const {createFlowProject} = await import(src+'lib/FlowFormat.ts')
const {BlockHooks} = await import(src+'hooks/blocks/BlockHooks.ts')
const {Delay} = await import(src+'containers/Delay.ts')
const {InPort} = await import(src+'containers/InPort.ts')
const {rebuildPorts} = await import(src+'lib/PortRebuilder.ts')
const {ReactFlowProvider,useStoreApi} = await import('reactflow')
const blank = name => JSON.stringify(createFlowProject(name,[],[]))
const current = () => panels.CenterPane
const explorer = () => panels.LeftPanel
const open = file => act(async()=>{ await panels.WelcomeScreen.onOpenRecent(file) })
const change = path => act(async()=>{ await explorer().onOpenGraph(path) })
const deferred = () => Promise.withResolvers()

// ReactDOM needs host methods for the outer layout. No browser or renderer dependencies.
const host = () => ({
    nodeType:1, nodeName:'DIV', tagName:'DIV', namespaceURI:'http://www.w3.org/1999/xhtml',
    ownerDocument:doc, style:{}, addEventListener(){}, removeEventListener(){},
    setAttribute(){}, removeAttribute(){}, insertBefore(){}, appendChild(){}, removeChild(){}
})
const doc = {nodeType:9, addEventListener(){}, removeEventListener(){}, createElement:host, createElementNS:host,
    createTextNode:()=>({nodeType:3}), documentElement:{}, activeElement:null,body:{}}
globalThis.IS_REACT_ACT_ENVIRONMENT = true

function editor(t) {
    const files = {'/a.flow':blank('alpha'), '/b.flow':blank('beta'), '/c.flow':blank('gamma')}
    const writes = []
    const events = {}
    let close
    const api = {
        readFile:async path=>files[path],
        projectDigest:async path=>path in files ? createHash('sha256').update(files[path]).digest('hex') : null,
        writeFile:async (path,data,expected)=>{
            if(expected!==undefined && await api.projectDigest(path)!==expected) throw Error('Project changed on disk')
            writes.push([path,data]);files[path]=data
        },
        createProject:async (parent,name,data)=>{
            const path = parent+'/'+name+'/'+name+'.flow'
            if (path in files) throw Error('already exists')
            await api.writeFile(path,data)
            return path
        },
        listDirectory:async()=>[], ensureDirectory:async()=>{},
        getPreferences:async()=>({}),setPreferences:async()=>{},
        confirm:async()=>false,
        onBeforeClose(handler){close=handler;return ()=>{close=undefined}}
    }
    globalThis.document = doc
    globalThis.HTMLElement = class {}
    globalThis.localStorage = {removeItem(){}}
    globalThis.window = {
        document:doc, HTMLIFrameElement:class{}, HTMLElement, electronAPI:api,
        addEventListener(event,handler){events[event]=handler},
        removeEventListener(event,handler){if(events[event]===handler) delete events[event]},
        confirm:()=>false, setTimeout:()=>0, clearTimeout(){}
    }
    globalThis.fetch = async()=>{throw Error('Unexpected fetch')}
    const root = createRoot(host())
    act(()=>root.render(React.createElement(App)))
    t.after(()=>act(()=>root.unmount()))
    return {files,api,writes,focus:()=>act(async()=>{await events.focus()}), close:()=>close(), key:key=>act(()=>events.keydown({ctrlKey:true,key,preventDefault(){}}))}
}

test('a second new project cannot replace an existing project',async t=>{
    const {files} = editor(t)
    files['/tmp/blank/blank.flow'] = translator
    await assert.rejects(async()=>{await act(async()=>panels.WelcomeScreen.onNew('blank','/tmp'))}, /already exists/)
    assert.equal(files['/tmp/blank/blank.flow'],translator)
})

test('Home from a library child then New starts with an empty, editable root',async t=>{
    const {files} = editor(t)
    files['/a.flow'] = translator
    await open('/a.flow')
    const nco = current().nodes.find(n=>n.id==='nco')
    act(()=>emitter.emit('drill_into',{...nco.data,_nodeId:nco.id}))
    assert.equal(current().breadCrumbs.length,2)
    await act(async()=>panels.Navbar.onGoHome())
    await act(async()=>panels.WelcomeScreen.onNew('blank','/tmp'))
    await act(async()=>{await explorer().saveProject()})
    const saved = JSON.parse(files['/tmp/blank/blank.flow'])
    assert.equal(saved.name,'blank')
    assert.deepEqual(saved.graph,{nodes:[],edges:[]})
    assert.equal(current().breadCrumbs.length,1)
    assert.deepEqual(current().tests,[])
})

for (const reverse of [false,true]) test('overlapping opens keep document and path paired, reverse='+reverse,async t=>{
    const {files,api,writes} = editor(t)
    await open('/a.flow')
    act(()=>current().setModuleName('edited_alpha'))
    const b = deferred(), c = deferred()
    api.readFile = path=>path==='/b.flow'?b.promise:c.promise
    const first=explorer().onOpenGraph('/b.flow')
    const second=explorer().onOpenGraph('/c.flow')
    const finishB=()=>act(async()=>{b.resolve(files['/b.flow']);await first})
    const finishC=()=>act(async()=>{c.resolve(files['/c.flow']);await second})
    if (reverse) {await finishC();await finishB()} else {await finishB();await finishC()}
    assert.equal(current().projectPath,'/c.flow')
    assert.equal(current().moduleName,'gamma')
    assert.equal(JSON.parse(files['/a.flow']).name,'edited_alpha')
    assert.ok(writes.filter(([path])=>path==='/a.flow').every(([,text])=>JSON.parse(text).name==='edited_alpha'))
})

test('dirty file tabs survive reopen, canceled switch, Home and native close',async t=>{
    const {close} = editor(t)
    await open('/a.flow')
    const file={id:'file:/work.py',kind:'hdl',label:'work.py',filePath:'/work.py',file:{fileName:'work.py',fileContent:'edit'},dirty:true}
    act(()=>explorer().onOpenTab(file))
    act(()=>explorer().onOpenTab({...file,file:{...file.file,fileContent:'disk'},dirty:false}))
    assert.equal(current().tabs.find(tab=>tab.id===file.id).file.fileContent,'edit')
    await change('/b.flow')
    await act(async()=>panels.Navbar.onGoHome())
    assert.equal(await close(),false)
    assert.equal(current().projectPath,'/a.flow')
    assert.ok(current().tabs.some(tab=>tab.id===file.id && tab.dirty))
})

test('native close flushes latest changes and refuses a failed write',async t=>{
    const {files,api,close} = editor(t)
    await open('/a.flow')
    act(()=>current().setModuleName('latest'))
    const write=api.writeFile
    api.writeFile=async()=>{throw Error('disk full')}
    assert.equal(await close(),false)
    assert.equal(JSON.parse(files['/a.flow']).name,'alpha')
    api.writeFile=write
    assert.equal(await close(),true)
    assert.equal(JSON.parse(files['/a.flow']).name,'latest')
})

test('late HDL generation cannot publish into a different project with the same design',async t=>{
    const {files} = editor(t)
    files['/b.flow']=files['/a.flow']
    await open('/a.flow')
    const response=deferred()
    globalThis.fetch=()=>response.promise
    let job
    act(()=>{job=current().generateHDL()})
    await change('/b.flow')
    await act(async()=>{
        response.resolve({ok:true,json:async()=>({success:true,files:[{filename:'alpha.v',content:'module alpha(); endmodule',trace:[]}]})})
        await job
    })
    assert.equal(current().hdlState,'HDL not generated')
    assert.deepEqual(explorer().generatedFiles,[])
    assert.deepEqual(current().tabs.map(tab=>tab.id),['diagram'])
})

test('removing a dynamic port and its wire is one undoable edit, also after save/reload',async t=>{
    const {files,key} = editor(t)
    const d=new Delay()
    const enable=d.params.find(p=>p.id==='useClockEnable')
    enable.value=true
    Object.assign(d,rebuildPorts('delay',d.params,d.inputPorts,d.outputPorts))
    files['/a.flow']=JSON.stringify(createFlowProject('test',[
        {id:'en',position:{x:0,y:0},data:new InPort()}, {id:'d',position:{x:100,y:0},data:d}
    ],[{id:'enableWire',source:'en',target:'d',sourceHandle:'dout_0',targetHandle:'enable'}]))
    await open('/a.flow')
    const block=()=>current().nodes.find(n=>n.id==='d').data
    let inspector
    function Inspector() {inspector=BlockHooks('d',block());return null}
    const panel=createRoot(host())
    act(()=>panel.render(React.createElement(ReactFlowProvider,null,React.createElement(Inspector))))
    t.after(()=>act(()=>panel.unmount()))
    act(()=>inspector.setParam({...enable,value:false}))
    function check(enabled){
        assert.equal(block().inputPorts.some(p=>p.id==='enable'),enabled)
        assert.equal(current().edges.some(e=>e.id==='enableWire'),enabled)
    }
    check(false)
    key('z');check(true)
    key('y');check(false)
    key('z');check(true)
    await change('/b.flow')
    await change('/a.flow')
    check(true)
})

test('an edit during generation invalidates a late export even before disk writes',async t=>{
    const {writes}=editor(t)
    await open('/a.flow')
    const response=deferred()
    globalThis.fetch=()=>response.promise
    let job
    act(()=>{job=current().generateHDL()})
    act(()=>current().setModuleName('updated'))
    await act(async()=>{
        response.resolve({ok:true,json:async()=>({success:true,files:[{filename:'alpha.v',content:'stale'}]})})
        await job
    })
    assert.deepEqual(writes,[])
    assert.deepEqual(explorer().generatedFiles,[])
    assert.equal(current().hdlState,'HDL not generated')
})

test('a late directory read never replaces a newer export',async t=>{
    const {api,files}=editor(t)
    const directory=deferred()
    api.listDirectory=()=>directory.promise
    files['/hdl/old.v']='prior export'
    await open('/a.flow')
    globalThis.fetch=async()=>({ok:true,json:async()=>({success:true,files:[{filename:'alpha.v',content:'fresh'}]})})
    await act(async()=>{await current().generateHDL()})
    await act(async()=>{directory.resolve(['old.v'])})
    assert.equal(files['/hdl/alpha.v'],'fresh')
    assert.deepEqual(explorer().generatedFiles.map(file=>file.fileContent),['fresh'])
})

test('close waits for in-flight save and a later edit, including a revert',async t=>{
    const {files,api,close}=editor(t)
    await open('/a.flow')
    const finish=deferred()
    const write=api.writeFile
    let first=true
    api.writeFile=async(...args)=>{
        if(first){first=false;await finish.promise}
        await write(...args)
    }
    act(()=>current().setModuleName('temporary'))
    const manual=explorer().saveProject()
    act(()=>current().setModuleName('alpha'))
    const leaving=close()
    finish.resolve()
    await manual
    assert.equal(await leaving,true)
    assert.equal(JSON.parse(files['/a.flow']).name,'alpha')
})

test('a failed destination leaves the existing hierarchy and edits untouched',async t=>{
    const {files}=editor(t)
    files['/a.flow']=translator
    files['/bad.flow']='{broken'
    await open('/a.flow')
    const nco=current().nodes.find(n=>n.id==='nco')
    act(()=>emitter.emit('drill_into',{...nco.data,_nodeId:nco.id}))
    await assert.rejects(explorer().onOpenGraph('/bad.flow'))
    assert.equal(current().projectPath,'/a.flow')
    assert.equal(current().breadCrumbs.length,2)
    assert.equal(current().moduleName,nco.data.name)
})

test('edited JSON imports ask before discard and never autosave to their source',async t=>{
    const {files,writes,close}=editor(t)
    files['/graph.json']=translator
    await open('/graph.json')
    assert.equal(current().projectPath,null)
    act(()=>current().setModuleName('draft'))
    await change('/b.flow')
    assert.equal(current().moduleName,'draft')
    assert.equal(await close(),false)
    assert.deepEqual(writes,[])
})

test('saved projects autosave only after an edit and retain scripts, vectors and probes',async t=>{
    const {files,writes}=editor(t)
    await open('/a.flow')
    act(()=>current().setTests([{id:'one',name:'test',script:'print(1)',status:'idle'}]))
    act(()=>explorer().setVectorInputs({x:'1 2'}))
    act(()=>explorer().setSelectedProbeIds(['x']))
    await act(async()=>delay(1550))
    const saved=JSON.parse(files['/a.flow'])
    assert.equal(writes.length,1)
    assert.equal(saved.tests[0].script,'print(1)')
    assert.deepEqual(saved.simState.vectorInputs,{x:'1 2'})
    assert.deepEqual(saved.simState.selectedProbeIds,['x'])
    await change('/b.flow')
    assert.equal(writes.length,1)
})


test('subsystem grouping is a single undoable edit and persists across reopen',async t=>{
    const {files,key}=editor(t)
    const a={id:'left',type:'defaultNode',selected:true,position:{x:0,y:0},data:new Delay()}
    const b={id:'right',type:'defaultNode',selected:true,position:{x:100,y:0},data:new Delay()}
    b.data.name='delay_2'
    const edge={id:'wire',source:a.id,target:b.id,sourceHandle:'dout_0',targetHandle:'din_0'}
    files['/a.flow']=JSON.stringify(createFlowProject('paired',[a,b],[edge]))
    await open('/a.flow')
    const {default:SubsystemPanel}=await import(src+'components/flowgraph/SubsystemPanel.tsx')
    let button
    function Group(){
        const store=useStoreApi()
        React.useLayoutEffect(()=>{
            store.getState().setNodes(current().nodes)
            store.getState().setEdges(current().edges)
        },[store])
        button=SubsystemPanel(current())?.props.children
        return null
    }
    const panel=createRoot(host())
    act(()=>panel.render(React.createElement(ReactFlowProvider,null,React.createElement(Group))))
    t.after(()=>act(()=>panel.unmount()))
    act(()=>button.props.onClick())
    assert.equal(current().nodes.length,1)
    assert.equal(current().edges.length,0)
    key('z')
    assert.deepEqual(current().nodes.map(n=>n.id),['left','right'])
    assert.deepEqual(current().edges.map(e=>e.id),['wire'])
    key('y')
    assert.equal(current().nodes.length,1)
    await change('/b.flow')
    await change('/a.flow')
    assert.deepEqual(current().nodes[0].data.graph.nodes.map(n=>n.id),['left','right'])
    assert.deepEqual(current().nodes[0].data.graph.edges.map(e=>e.id),['wire'])
})


test('a delayed dialog from a retired session cannot reopen an old destination',async t=>{
    const {api}=editor(t)
    await open('/a.flow')
    const picker=deferred()
    api.openFileDialog=()=>picker.promise
    const stale=explorer().openProject()
    await change('/b.flow')
    act(()=>current().setModuleName('unsaved_beta'))
    await act(async()=>{picker.resolve('/c.flow');await stale})
    assert.equal(current().projectPath,'/b.flow')
    assert.equal(current().moduleName,'unsaved_beta')
})

async function paneProbe(t,overrides=()=>({})){
    const {default:CenterPane}=await import(src+'components/layout/CenterPane.tsx')
    let view
    function Pane(){
        view=CenterPane({...current(),...overrides()})
        return null
    }
    function find(prop,value,el=view){
        if(!el || typeof el!=='object')return
        if(el.props?.[prop]===value)return el.props
        for (const child of [el.props?.children].flat(Infinity)){
            if(!child)continue
            const result=find(prop,value,child)
            if(result)return result
        }
    }
    const pane=createRoot(host())
    const show=()=>act(()=>pane.render(React.createElement(ReactFlowProvider,null,React.createElement(Pane))))
    t.after(()=>act(()=>pane.unmount()))
    show()
    return {show,find}
}

test('a delayed save cannot clear dirty state for newer file edits',async t=>{
    const {api}=editor(t)
    await open('/a.flow')
    const file={id:'file:/work.py',kind:'hdl',label:'work.py',filePath:'/work.py',file:{fileName:'work.py',fileContent:'edit'},dirty:true}
    act(()=>explorer().onOpenTab(file))
    const {find}=await paneProbe(t)
    const saved=deferred()
    api.writeFile=()=>saved.promise
    act(()=>find('title','Save file (Ctrl/Cmd+S)').onClick())
    act(()=>find('value','edit').onChange('later'))
    await act(async()=>saved.resolve())
    act(()=>current().closeTab(file.id))
    const kept=current().tabs.find(tab=>tab.id===file.id)
    assert.equal(kept?.file.fileContent,'later')
    assert.equal(kept?.dirty,true)
})

test('a late legacy testbench cannot mark an edited design as passing or replace its saved run',async t=>{
    const {files,api}=editor(t)
    files['/a.flow']=JSON.stringify(createFlowProject('legacy',[],[],{tests:[{id:'one',name:'test',script:'print(1)'}]}))
    const saved=[]
    api.saveProjectRun=async(...args)=>{saved.push(args);return '/run'}
    await open('/a.flow')
    const result=deferred()
    const test=current().tests[0]
    const {show,find}=await paneProbe(t,()=>({
        tabs:[{id:test.id,kind:'test',test}],activeTab:test.id,
        authorizeTests:async()=>true,runTest:()=>result.promise
    }))
    let job
    await act(async()=>{job=find('aria-label','Run Python script').onClick()})
    assert.equal(current().tests[0].status,'running')
    act(()=>current().setModuleName('edited'))
    show()
    await act(async()=>{
        result.resolve({pass:true,clocks:3,signals:{},runFiles:{'manifest.json':'{}'}})
        await job
    })
    assert.equal(current().tests[0].status,'idle')
    assert.deepEqual(saved,[])
})

test('reload replaces the graph and asks for trust again before running changed Python',async t=>{
    const {api,files,focus,writes}=editor(t)
    files['/a.flow']=translator
    api.confirm=async()=>true
    await open('/a.flow')
    assert.equal(await current().authorizeTests(),true)
    const changed=JSON.parse(translator)
    changed.name='edited'
    changed.tests[0].script='print(42)'
    files['/a.flow']=JSON.stringify(changed)
    await focus()
    assert.equal(panels.ProjectChangeNotice.missing,false)
    assert.notEqual(current().moduleName,'edited')
    await act(async()=>panels.ProjectChangeNotice.reload())
    assert.equal(current().moduleName,'edited')
    assert.equal(current().tests[0].script,'print(42)')
    api.confirm=async()=>false
    assert.equal(await current().authorizeTests(),false)
    assert.deepEqual(writes,[])
})

test('external changes pause autosave and canceling reload preserves unsaved changes',async t=>{
    const {api,files,focus,writes,close}=editor(t)
    await open('/a.flow')
    act(()=>current().setModuleName('local'))
    files['/a.flow']=blank('external')
    assert.equal(await close(),false)
    await focus()
    await act(async()=>delay(1570))
    await act(async()=>panels.ProjectChangeNotice.reload())
    assert.equal(current().moduleName,'local')
    await act(async()=>panels.ProjectChangeNotice.keepMine())
    assert.deepEqual(writes,[])
    assert.equal(files['/a.flow'],blank('external'))
    api.confirm=async()=>true
    await act(async()=>panels.ProjectChangeNotice.reload())
    assert.equal(current().moduleName,'external')
    assert.deepEqual(writes,[])
    act(()=>current().setModuleName('next_edit'))
    assert.equal(await close(),true)
    assert.equal(JSON.parse(files['/a.flow']).name,'next_edit')
})

test('failed reload preserves the graph and Keep mine checks for a second external change',async t=>{
    const {api,files,focus,writes}=editor(t)
    await open('/a.flow')
    files['/a.flow']='{'
    await focus()
    await act(async()=>panels.ProjectChangeNotice.reload())
    assert.equal(current().moduleName,'alpha')
    api.confirm=async()=>true
    files['/a.flow']=blank('second')
    await act(async()=>panels.ProjectChangeNotice.keepMine())
    assert.equal(files['/a.flow'],blank('second'))
    assert.deepEqual(writes,[])
    await focus()
    await act(async()=>panels.ProjectChangeNotice.keepMine())
    assert.equal(JSON.parse(files['/a.flow']).name,'alpha')
    delete files['/a.flow']
    await focus()
    assert.equal(panels.ProjectChangeNotice.missing,true)
    await act(async()=>panels.ProjectChangeNotice.keepMine())
    assert.equal(JSON.parse(files['/a.flow']).name,'alpha')
})
