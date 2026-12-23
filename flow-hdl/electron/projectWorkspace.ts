import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import {saveLatest} from './testResults.ts';

function validateProject(name: string, content: string) {
    if (!/^[a-zA-Z_][a-zA-Z0-9_]{0,79}$/.test(name)) throw Error('Invalid project name');
    if (typeof content !== 'string' || Buffer.byteLength(content) > 16 * 1024 * 1024) throw Error('Project exceeds 16 MiB');
    const document = JSON.parse(content);
    if (document.format !== 'flow-project' || document.formatVersion !== 2 || !document.graph) throw Error('Expected a v2 editor project');
}

async function initializeProject(directory: string, name: string, content: string) {
    const file = path.join(directory, `${name}.flow`);
    try {
        await fs.mkdir(path.join(directory, 'hdl'));
        await fs.writeFile(file, content, {encoding: 'utf8', flag: 'wx', flush: true});
    } catch (error) {throw Error(`Project creation incomplete at ${directory}: ${String(error)}`);}
    return file;
}

export async function createProject(parent: string, name: string, content: string) {
    validateProject(name, content);
    const directory = path.join(await fs.realpath(parent), name);
    try {
        // A New Project must never adopt or overwrite an existing directory.
        await fs.mkdir(directory);
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EEXIST')
            throw Error(`The folder ${directory} already exists. Choose a different project name or location.`);
        throw error;
    }
    return initializeProject(directory, name, content);
}

export async function createExampleProject(parent: string, name: string, content: string) {
    validateProject(name, content);
    const root = await fs.realpath(parent);
    return initializeProject(await fs.mkdtemp(path.join(root, `${name}-`)), name, content);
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
    return saveLatest(sim,testId,files);
}
