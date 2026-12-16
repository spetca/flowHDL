import {createHash} from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import {parseTestMeta} from '../src/lib/TestMeta.ts';
import {parseRunManifest} from '../src/lib/SavedRun.ts';
import {RUN_ARTIFACT_LIMIT_MIB} from '../src/lib/SimulationLimits.ts';

async function regularText(file: string, maxBytes: number) {
    const stat = await fs.lstat(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > maxBytes) throw Error(`Invalid or oversized run artifact: ${path.basename(file)}`);
    const text = await fs.readFile(file, 'utf8');
    if (Buffer.byteLength(text) > maxBytes) throw Error('Run artifact grew beyond the read limit');
    return text;
}

export async function readSavedRun(directory: string): Promise<Record<string, string>> {
    const root = await fs.realpath(directory);
    const manifestText = await regularText(path.join(root, 'manifest.json'), 64 * 1024);
    const manifest = parseRunManifest(manifestText);
    const files: Record<string, string> = {'manifest.json': manifestText};
    let remaining = RUN_ARTIFACT_LIMIT_MIB * 1024 * 1024 - Buffer.byteLength(manifestText);
    for (const name of manifest.files) {
        const content = await regularText(path.join(root, name), remaining);
        remaining -= Buffer.byteLength(content);
        files[name] = content;
    }
    // The project snapshot lives beside results. Never follow a path supplied by a manifest.
    const parent = path.dirname(root);
    const folder = path.basename(parent);
    const meta = parseTestMeta(manifest.meta);
    if (meta && path.basename(root)==='results' && /^[a-zA-Z0-9_-]+$/.test(folder) && !('sim.py' in files)) {
        const script = await regularText(path.join(parent, folder+'.py'), remaining).catch(()=>undefined);
        if (script !== undefined && createHash('sha256').update(script).digest('hex')===meta.scriptHash)
            files['sim.py'] = script;
    }
    return files;
}

export async function listSavedRuns(projectFile: string) {
    const project = await fs.realpath(projectFile);
    const base = path.join(path.dirname(project), 'sim');
    const rows: Array<{path: string; name: string; meta?:import('../src/lib/TestMeta.ts').TestMeta; testId?: string; date: string; outcome: string; error?: string}> = [];
    const directories = async (directory: string) => {
        try {
            const stat = await fs.lstat(directory);
            if (!stat.isDirectory() || stat.isSymbolicLink()) throw Error('Run history directory must not be a link');
            const entries = await fs.readdir(directory, {withFileTypes: true});
            if (entries.length > 1000) throw Error('Run history exceeds 1000 entries in a folder; use Explorer');
            return entries.filter(entry => entry.isDirectory() && !entry.isSymbolicLink());
        } catch (error) {if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []; throw error;}
    };
    const add = async (directory:string, name:string) => {
        if (rows.length >= 1000) throw Error('Run history exceeds 1000 runs; use Explorer');
        try {
            const manifest = parseRunManifest(await regularText(path.join(directory, 'manifest.json'), 64 * 1024));
            rows.push({path: directory, meta:parseTestMeta(manifest.meta), testId: manifest.test?.id, name: manifest.test?.name ?? name, date: manifest.createdAt ?? '', outcome: manifest.outcome ?? 'capture'});
        } catch (error) {
            rows.push({path: directory, name: name, date: '', outcome: 'unreadable', error: String(error)});
        }
    };
    const tests = await directories(base);
    if (!tests.length) return rows;
    const indexed = new Map<string,string>();
    try {
        const report = JSON.parse(await regularText(path.join(base,'meta.json'),16*1024*1024));
        for (const entry of report.tests) {
            if (entry.layout==='results' && typeof entry.folder==='string')
                indexed.set(entry.id,path.join(base,entry.folder,'results'));
        }
    } catch { /* Legacy projects and recovered folders can be opened without an index. */ }
    for (const test of tests) {
        if (test.name.startsWith('.flow-')) continue;
        const current = path.join(base,test.name,'results');
        const info = await fs.lstat(current).catch(()=>undefined);
        if (info?.isDirectory()) await add(current,test.name);
        for (const run of await directories(path.join(base, test.name, 'runs')))
            await add(path.join(base,test.name,'runs',run.name),test.name);
    }
    const currentIds = new Set(rows.filter(row=>row.testId && indexed.get(row.testId)===row.path).map(row=>row.testId));
    return rows.filter(row=>!row.testId || !currentIds.has(row.testId) || indexed.get(row.testId)===row.path)
        .sort((a,b)=>b.date.localeCompare(a.date) || a.path.localeCompare(b.path));
}
