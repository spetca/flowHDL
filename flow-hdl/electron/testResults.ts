import {readSavedRun} from './savedRuns.ts';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import {createHash, randomUUID} from 'node:crypto';
import {parseTestMeta,type TestMeta} from '../src/lib/TestMeta.ts';
import {parseRunManifest} from '../src/lib/SavedRun.ts';
import {saveScriptRunFiles} from './scriptRunFiles.ts';

export async function projectGitHash(file:string) {
    try {
        const project = await fs.realpath(file);
        if (!project.endsWith('.flow') || !(await fs.stat(project)).isFile()) return null;
        const env = Object.fromEntries(Object.entries(process.env).filter(([key])=>!key.startsWith('GIT_')));
        const {stdout} = await promisify(execFile)('git',['rev-parse','--verify','HEAD'],{
            cwd:path.dirname(project),timeout:2000, windowsHide:true,env
        });
        const hash=stdout.trim();
        return /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(hash) ? hash : null;
    } catch {return null;}
}

type Entry = TestMeta & {layout?:"results";id:string;name:string;completedAt:string;folder:string;checksum:string};
const checksum = (files:Record<string,string>) => {
    const hash=createHash('sha256');
    for (const name of Object.keys(files).sort()) {
        hash.update(name+'\0'+Buffer.byteLength(files[name])+'\0').update(files[name]);
    }
    return hash.digest('hex');
};

// Replace only an intact pair of managed files and artifacts. An edited
// snapshot, an extra file or a link makes the whole directory user-owned.
async function managed(parent:string, entry:Entry) {
    if (entry.layout!=='results' || !/^[a-zA-Z0-9_-]{1,80}$/.test(entry.folder)) return false;
    const dir=path.join(parent,entry.folder);
    const results=path.join(dir,'results');
    try {
        if (!(await fs.lstat(dir)).isDirectory() || !(await fs.lstat(results)).isDirectory()
            || (await fs.readdir(dir)).length!==2) return false;
        const files=await readSavedRun(results);
        const manifest=parseRunManifest(files['manifest.json']);
        return manifest.test?.id===entry.id && !manifest.files.includes('sim.py') && 'sim.py' in files
            && (await fs.readdir(results)).length===manifest.files.length+1 && checksum(files)===entry.checksum;
    } catch {return false;}
}

function folderName(name:string) {
    const stem=name.replace(/\.py$/i,'').replace(/[^a-zA-Z0-9_-]+/g,'_').slice(0,60) || 'test';
    return /^(con|aux|prn|nul|com[1-9]|lpt[1-9])$/i.test(stem) ? '_'+stem : stem;
}

async function persist(sim:string,id:string,files:Record<string,string>) {
    const manifest=parseRunManifest(files['manifest.json']);
    const meta=parseTestMeta(manifest.meta);
    if (Buffer.byteLength(files['manifest.json'])>65536) throw Error('Run manifest exceeds 64 KiB');
    if (!meta || manifest.test?.id!==id || !manifest.createdAt) throw Error('Invalid test metadata');
    const target=path.join(sim,'meta.json');
    let tests:Entry[]=[];
    try {
        const info=await fs.lstat(target);
        if (!info.isFile() || info.size>16*1024*1024) throw Error('Invalid sim/meta.json');
        const previous=JSON.parse(await fs.readFile(target,'utf8'));
        if (previous.format!=='flow-test-meta' || previous.formatVersion!==1 || !Array.isArray(previous.tests))
            throw Error('Existing sim/meta.json is not a Flow report');
        if (!previous.tests.every((t:Entry)=>parseTestMeta(t) && typeof t.name==='string' && typeof t.id==='string'
            && typeof t.folder==='string' && typeof t.checksum==='string')) throw Error('Invalid Flow report entry');
        tests=previous.tests;
    } catch (error) {if ((error as NodeJS.ErrnoException).code!=='ENOENT') throw error;}
    const previous=tests.find(t=>t.id===id);
    const replace=previous && await managed(sim,previous) ? previous : undefined;
    const source=files['sim.py'];
    if (typeof source!=='string' || createHash('sha256').update(source).digest('hex')!==meta.scriptHash ||
        !manifest.files.includes('sim.py') || manifest.files.length+1!==Object.keys(files).length ||
        !manifest.files.every(name=>Object.hasOwn(files,name))) throw Error('Incomplete test snapshot');
    const base=folderName(manifest.test.name);
    const used=new Set((await fs.readdir(sim)).filter(name=>name!==replace?.folder).map(name=>name.toLowerCase()));
    let folder=replace?.name===manifest.test.name ? replace.folder : base;
    for (let n=2;used.has(folder.toLowerCase());n++) folder=base+'_'+n;
    const directory=path.join(sim,folder);
    const snapshot={...files,'manifest.json':JSON.stringify({...manifest,files:manifest.files.filter(f=>f!=='sim.py')})};
    const entry:Entry={...meta,id,name:manifest.test.name,completedAt:manifest.createdAt,
        layout:"results",folder,checksum:checksum(snapshot)};
    tests=[...tests.filter(t=>t.id!==id),entry].sort((a,b)=>a.name.localeCompare(b.name));
    const totals={pass:0,fail:0,error:0,durationMs:0};
    for (const test of tests) {
        totals[test.status]++;
        totals.durationMs+=test.durationMs;
    }
    const temporary=target+'.'+randomUUID();
    const report=JSON.stringify({format:'flow-test-meta',formatVersion:1,totals,tests},null,2);
    if (Buffer.byteLength(report)>16*1024*1024) throw Error('Test summary exceeds 16 MiB');
    const stage=await fs.mkdtemp(path.join(sim,'.flow-save-'));
    const next=path.join(stage,'next');
    const backup=path.join(stage,'backup');
    try {
        await fs.mkdir(next);
        await fs.mkdir(backup);
        const artifacts=await saveScriptRunFiles(next,snapshot);
        await fs.rename(path.join(artifacts,'sim.py'),path.join(next,folder+'.py'));
        await fs.rename(artifacts,path.join(next,'results'));
        await fs.writeFile(temporary,report,{flag:'wx'});
    } catch (error) {
        await fs.rm(stage,{recursive:true}).catch(()=>{});
        throw error;
    }
    let moved=false, installed=false;
    try {
        if (replace) {
            await fs.rename(path.join(sim,replace.folder),path.join(backup,replace.folder));
            moved=true;
            if (!await managed(backup,replace)) throw Error('Test files changed during save');
        }
        await fs.rename(next,directory);
        installed=true;
        await fs.rename(temporary,target);
    } catch (error) {
        if (installed) await fs.rename(directory,next);
        if (moved && replace) await fs.rename(path.join(backup,replace.folder),path.join(sim,replace.folder));
        await fs.unlink(temporary).catch(()=>{});
        await fs.rm(stage,{recursive:true}).catch(()=>{});
        throw error;
    }
    await fs.rm(stage,{recursive:true}).catch(()=>{});
    return path.join(directory,'results');
}

// A single writer prevents concurrent tests from dropping each other's report rows.
let writer=Promise.resolve();
export function saveLatest(sim:string,id:string,files:Record<string,string>) {
    const pending=writer.then(()=>persist(sim,id,files));
    writer=pending.then(()=>{},()=>{});
    return pending;
}
