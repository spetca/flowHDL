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

const root=await realpath(await mkdtemp(join(tmpdir(),'flow-storage-')))
const startedAt=new Date().toISOString()
function files(id,name,source) {
    const meta={gitHash:null,startedAt,durationMs:1,clocks:1,status:'pass',metrics:{},
        scriptHash:createHash('sha256').update(source).digest('hex'),designHash:'a'.repeat(64)}
    const manifest={format:'flow-script-run',formatVersion:1,test:{id,name},meta,
        createdAt:startedAt,files:['sim.py','results.json']}
    return {'manifest.json':JSON.stringify(manifest),'sim.py':source,'results.json':'{}'}
}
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
