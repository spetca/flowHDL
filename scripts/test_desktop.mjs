import assert from 'node:assert/strict'
import {promises as fs} from 'node:fs'
import {tmpdir} from 'node:os'
import {join, dirname} from 'node:path'
import test from 'node:test'
import {createProject} from '../flow-hdl/electron/projectWorkspace.ts'
import {writeFileAtomic} from '../flow-hdl/electron/atomicWrite.ts'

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
