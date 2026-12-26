import assert from 'node:assert/strict'
import {existsSync, promises as fs} from 'node:fs'
import {tmpdir} from 'node:os'
import {join, delimiter, dirname} from 'node:path'
import {fileURLToPath} from 'node:url'
import {commandFolder, withCommands} from '../flow-hdl/electron/backendRuntime.ts'
import test from 'node:test'
import {addLibraryRoots, readModuleSource, scanModuleFolders} from '../flow-hdl/electron/moduleLibraries.ts'
import {createProject} from '../flow-hdl/electron/projectWorkspace.ts'
import {projectDigest, writeFileAtomic} from '../flow-hdl/electron/atomicWrite.ts'

async function temporary(t) {
    const dir = await fs.realpath(await fs.mkdtemp(join(tmpdir(), 'flow-desktop-')))
    t.after(() => fs.rm(dir, {recursive:true, force:true}))
    return dir
}

const document = JSON.stringify({name:'demo', format:'flow-project', formatVersion:2, graph:{nodes:[],edges:[]}})

test('New Project owns a fresh directory even when two requests race', async t => {
    const parent = await temporary(t)
    const attempts = await Promise.allSettled([createProject(parent,'demo',document),createProject(parent,'demo',document)])
    assert.equal(attempts.filter(attempt => attempt.status === 'fulfilled').length, 1)
    const file = attempts.find(attempt => attempt.status === 'fulfilled').value
    assert.equal(file,join(parent,'demo','demo.flow'))
    assert.deepEqual(await fs.readdir(join(dirname(file),'hdl')), [])
    await fs.writeFile(file,'edited')
    await assert.rejects(createProject(parent,'demo',document), /already exists/i)
    assert.equal(await fs.readFile(file,'utf8'),'edited')
    await fs.mkdir(join(parent,'other'))
    await assert.rejects(createProject(parent,'other',document), /already exists/i)
    await assert.rejects(createProject(parent,'../bad',document))
    await assert.rejects(createProject(parent,'invalid','{}'))
    assert.deepEqual((await fs.readdir(parent)).sort(), ['demo','other'])
})

test('failed replacement leaves the previous file intact and cleans up staging', async t => {
    const parent = await temporary(t)
    const file = await createProject(parent,'demo',document)
    const before = await fs.readdir(dirname(file))
    const fault = t.mock.method(fs,'rename', async (staged,destination) => {
        assert.equal(destination,file)
        assert.equal(dirname(staged),dirname(file))
        assert.equal(await fs.readFile(file,'utf8'),document)
        assert.equal(await fs.readFile(staged,'utf8'),'replacement')
        throw Error('simulated rename failure')
    })
    await assert.rejects(writeFileAtomic(file,'replacement'), /simulated rename failure/)
    assert.equal(await fs.readFile(file,'utf8'),document)
    assert.deepEqual(await fs.readdir(dirname(file)),before)
    fault.mock.restore()
    await writeFileAtomic(file,'retry')
    assert.equal(await fs.readFile(file,'utf8'),'retry')
})

test('overlapping saves publish in request order and keep executable bits', async t => {
    const parent = await temporary(t)
    const file = join(parent,'script.py')
    await fs.writeFile(file,'original',{mode:0o750})
    const mode = (await fs.stat(file)).mode
    const rename = fs.rename
    const order = []
    t.mock.method(fs,'rename',async (staged,destination) => {
        const data = await fs.readFile(staged,'utf8')
        if (data==='first') await new Promise(resolve=>setTimeout(resolve,40))
        await rename(staged,destination)
        order.push(data)
    })
    await Promise.all(['first','second','third'].map(content=>writeFileAtomic(file,content)))
    assert.deepEqual(order,['first','second','third'])
    assert.equal(await fs.readFile(file,'utf8'),'third')
    assert.equal((await fs.stat(file)).mode,mode)
})

test('existing compiler and simulator imports follow a backend port change', async t => {
    let publish
    globalThis.window = {electronAPI:{
        getApiBase: () => 'http://127.0.0.1:3001',
        onBackendChanged: callback => {publish=callback; return ()=>{}},
    }}
    t.after(()=>{delete globalThis.window})
    const client = await import('../flow-hdl/src/lib/ApiBase.ts')
    assert.equal(client.API_BASE,'http://127.0.0.1:3001')
    publish('http://127.0.0.1:3002')
    assert.equal(client.API_BASE,'http://127.0.0.1:3002')
})

test('library roots are recursive, distinct and read-only', async t => {
    const tmp = await temporary(t)
    const first = join(tmp,'first'), second = join(tmp,'second')
    const nested = join(first,'ip')
    await fs.mkdir(nested,{recursive:true})
    await fs.mkdir(second)
    const project = {...JSON.parse(document),id:'module',tests:[{name:'test',script:'private'}],simState:{vectorInputs:{x:'12'}}}
    const writes = [
        [join(nested,'a.flow'), JSON.stringify(project)],
        [join(first,'bad.flow'), 'invalid'],
        [join(first,'package.json'), '{}'],
        [join(first,'.hidden.flow'), JSON.stringify(project)],
        [join(second,'b.json'), JSON.stringify({...project, format:'flow-ir'})],
        [join(tmp,'unrelated.flow'), JSON.stringify(project)],
    ]
    for (const [name,contents] of writes) await fs.writeFile(name,contents)
    const roots = await addLibraryRoots([first],[second,first,nested])
    assert.deepEqual(roots,[first,second,nested])
    const folders = await scanModuleFolders([...roots,join(tmp,'missing')])
    assert.deepEqual(folders.map(folder=>folder.modules.length),[1,1,0,0])
    assert.deepEqual(folders[0].modules,[{name:'demo', file:join(nested,'a.flow'), relative:join('ip','a.flow'), tests:1}])
    assert.equal(folders[0].issues.length,1)
    assert.equal(folders[3].issues.length,1)
    const hardware = JSON.parse(await readModuleSource(roots,first,join('ip','a.flow')))
    assert.equal(hardware.name,'demo')
    assert.equal(hardware.tests,undefined)
    assert.equal(hardware.simState,undefined)
    await assert.rejects(readModuleSource(roots,first,'../unrelated.flow'))
    await assert.rejects(readModuleSource(roots,tmp,'unrelated.flow'))
    await assert.rejects(readModuleSource(roots,first,'package.json'))
    await assert.rejects(readModuleSource(roots.slice(1),first,join('ip','a.flow')))
    assert.equal(await fs.readFile(join(nested,'a.flow'),'utf8'),JSON.stringify(project))
})

test('a symlink cannot redirect a custom module read after discovery', async t => {
    const tmp = await temporary(t)
    const sub = join(tmp,'modules'), folder = join(sub,'nested')
    await fs.mkdir(folder,{recursive:true})
    const file = JSON.stringify({...JSON.parse(document),id:'module'})
    await fs.writeFile(join(folder,'a.flow'),file)
    await fs.writeFile(join(tmp,'a.flow'),file)
    assert.equal((await scanModuleFolders([sub]))[0].modules.length,1)
    await fs.rename(folder,join(tmp,'backup'))
    await fs.symlink(tmp,folder,process.platform==='win32' ? 'junction' : 'dir')
    assert.equal((await scanModuleFolders([sub]))[0].modules.length,0)
    await assert.rejects(readModuleSource([sub],sub,join('nested','a.flow')))
})

test('a queued save cannot replace an external edit or recreate a deleted project', async t => {
    const parent = await temporary(t)
    const file = await createProject(parent,'demo',document)
    const original = await projectDigest(file)
    const other = file+'.tmp'
    const edit = document.replace('demo','next')
    await fs.writeFile(other,edit)
    await fs.rename(other,file)
    const changed = await projectDigest(file)
    assert.notEqual(changed,original)
    await assert.rejects(writeFileAtomic(file,'stale',original),/changed on disk/)
    assert.equal(await fs.readFile(file,'utf8'),edit)
    const first = writeFileAtomic(file,document,changed)
    const second = writeFileAtomic(file,'stale',changed)
    await first
    await assert.rejects(second,/changed on disk/)
    assert.equal(await projectDigest(file),original)
    await fs.unlink(file)
    assert.equal(await projectDigest(file),null)
    await assert.rejects(writeFileAtomic(file,'stale',original),/changed on disk/)
    await writeFileAtomic(file,document,null)
    await assert.rejects(writeFileAtomic(file,'stale',null),/changed on disk/)
    assert.equal(await projectDigest(file),original)
    assert.deepEqual((await fs.readdir(dirname(file))).sort(),['demo.flow','hdl'])
})

test('The terminal finds the flow command first', () => {
    const folder = commandFolder(false, '', fileURLToPath(new URL('../flow-hdl/dist-electron', import.meta.url)));
    assert.ok(existsSync(join(folder, process.platform === 'win32' ? 'flow.cmd' : 'flow')));
    assert.equal(commandFolder(true, join('app', 'resources'), ''), join('app', 'resources', 'runtime', 'bin'));
    assert.deepEqual(withCommands({Path: 'a', HOME: 'h'}, folder), {Path: folder + delimiter + 'a', HOME: 'h'});
    assert.deepEqual(withCommands({}, folder), {PATH: folder});
});
