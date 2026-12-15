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
    for (const test of await directories(base)) {
        for (const run of await directories(path.join(base, test.name, 'runs'))) {
            if (rows.length >= 1000) throw Error('Run history exceeds 1000 runs; use Explorer');
            const directory = path.join(base, test.name, 'runs', run.name);
            try {
                const manifest = parseRunManifest(await regularText(path.join(directory, 'manifest.json'), 64 * 1024));
                rows.push({path: directory, meta:parseTestMeta(manifest.meta), testId: manifest.test?.id, name: manifest.test?.name ?? test.name, date: manifest.createdAt ?? '', outcome: manifest.outcome ?? 'capture'});
            } catch (error) {
                rows.push({path: directory, name: test.name, date: '', outcome: 'unreadable', error: String(error)});
            }
        }
    }
    return rows.sort((a, b) => b.date.localeCompare(a.date) || a.path.localeCompare(b.path));
}
