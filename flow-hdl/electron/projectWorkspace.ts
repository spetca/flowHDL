import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import {saveLatest} from './testResults.ts';
import {saveScriptRunFiles} from './scriptRunFiles.ts';

export async function createExampleProject(parent: string, name: string, content: string): Promise<string> {
    if (!/^[a-zA-Z_][a-zA-Z0-9_]{0,79}$/.test(name)) throw Error('Invalid project name');
    if (typeof content !== 'string' || Buffer.byteLength(content) > 16 * 1024 * 1024) throw Error('Project exceeds 16 MiB');
    const document = JSON.parse(content);
    if (document.format !== 'flow-project' || document.formatVersion !== 2 || !document.graph) throw Error('Expected a v2 editor project');
    const root = await fs.realpath(parent);
    const directory = await fs.mkdtemp(path.join(root, `${name}-`));
    const file = path.join(directory, `${name}.flow`);
    try {
        await fs.mkdir(path.join(directory, 'generated'));
        await fs.writeFile(file, content, {encoding: 'utf8', flag: 'wx'});
    } catch (error) {throw Error(`Project creation incomplete at ${directory}: ${String(error)}`);}
    return file;
}

async function childDirectory(parent: string, name: string) {
    const directory = path.join(parent, name);
    try {await fs.mkdir(directory);} catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
    const info = await fs.lstat(directory);
    if (!info.isDirectory() || info.isSymbolicLink()) throw Error(`Run directory must not be a link: ${directory}`);
    return directory;
}

export async function saveProjectRun(projectFile: string, testId: string, files: Record<string, string>) {
    if (!/^[a-zA-Z0-9_-]{1,80}$/.test(testId)) throw Error('Invalid test identity');
    const project = await fs.realpath(projectFile);
    if (!project.toLowerCase().endsWith('.flow') || !(await fs.stat(project)).isFile()) throw Error('Save a .flow project before automatic run storage');
    const sim = await childDirectory(path.dirname(project), 'sim');
    const test = await childDirectory(sim, testId);
    const runs = await childDirectory(test, 'runs');
    if (files['manifest.json'] && JSON.parse(files['manifest.json']).meta) return saveLatest(sim,runs,testId,files);
    return saveScriptRunFiles(runs, files);
}
