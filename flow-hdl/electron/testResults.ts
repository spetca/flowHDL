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

type Entry = TestMeta & {id:string;name:string;completedAt:string;folder:string;checksum:string};
const checksum = (files:Record<string,string>) => {
    const hash=createHash('sha256');
    for (const name of Object.keys(files).sort()) {
        hash.update(name+'\0'+Buffer.byteLength(files[name])+'\0').update(files[name]);
    }
    return hash.digest('hex');
};

// Only retire unmodified artifacts from a previous managed save. Legacy folders
// and explicit exports never enter this index.
async function retire(runs:string, previous:Entry) {
    if (!/^run-[a-zA-Z0-9]{6}$/.test(previous.folder)) return;
    const dir=path.join(runs,previous.folder);
    if (!(await fs.lstat(dir)).isDirectory()) return;
    const names=await fs.readdir(dir);
    const manifestFile=path.join(dir,'manifest.json');
    const stat=await fs.lstat(manifestFile);
    if (!stat.isFile() || stat.size>65536) return;
    const manifest=parseRunManifest(await fs.readFile(manifestFile,'utf8'));
    if (!parseTestMeta(manifest.meta) || manifest.test?.id!==previous.id || names.length!==manifest.files.length+1 ||
        manifest.files.some(name=>!names.includes(name))) return;
    const hash=createHash('sha256');
    for (const name of names.sort()) {
        const file=path.join(dir,name);
        const info=await fs.lstat(file);
        if (!info.isFile() || info.size>128*1024*1024) return;
        hash.update(name+'\0'+info.size+'\0').update(await fs.readFile(file));
    }
    if (hash.digest('hex')!==previous.checksum) return;
    for (const name of names) await fs.unlink(path.join(dir,name));
    await fs.rmdir(dir);
}

async function persist(sim:string,runs:string,id:string,files:Record<string,string>) {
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
    const directory=await saveScriptRunFiles(runs,files);
    const entry:Entry={...meta,id,name:manifest.test.name,completedAt:manifest.createdAt,
        folder:path.basename(directory),checksum:checksum(files)};
    tests=[...tests.filter(t=>t.id!==id),entry].sort((a,b)=>a.name.localeCompare(b.name));
    const totals={pass:0,fail:0,error:0,durationMs:0};
    for (const test of tests) {
        totals[test.status]++;
        totals.durationMs+=test.durationMs;
    }
    const temporary=target+'.'+randomUUID();
    const report=JSON.stringify({format:'flow-test-meta',formatVersion:1,totals,tests},null,2);
    if (Buffer.byteLength(report)>16*1024*1024) throw Error('Test summary exceeds 16 MiB');
    await fs.writeFile(temporary,report,{flag:'wx'});
    await fs.rename(temporary,target);
    if (previous) await retire(runs,previous).catch(()=>{}); // Keep any file that could not be checked.
    return directory;
}

// A single writer prevents concurrent tests from dropping each other's report rows.
let writer=Promise.resolve();
export function saveLatest(sim:string,runs:string,id:string,files:Record<string,string>) {
    const pending=writer.then(()=>persist(sim,runs,id,files));
    writer=pending.then(()=>{},()=>{});
    return pending;
}
