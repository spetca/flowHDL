import {lstat, readdir, readFile, realpath} from 'node:fs/promises';
import path from 'node:path';
import {VCD_LIMIT_MIB} from '../src/lib/SimulationLimits.ts';

async function resolveEntry(root: string, relative: string) {
    if (path.isAbsolute(relative)) throw Error('Use a project-relative path.');
    const base = await realpath(root);
    const candidate = path.resolve(base, relative);
    const inside = (value: string) => {
        const rel = path.relative(base, value);
        return rel === '' || (!rel.startsWith(`..${path.sep}`) && rel !== '..' && !path.isAbsolute(rel));
    };
    if (!inside(candidate) || !inside(await realpath(candidate))) throw Error('Path is outside the project.');
    return candidate;
}

export async function listProjectEntries(root: string, relative = '') {
    const directory = await resolveEntry(root, relative);
    return (await readdir(directory, {withFileTypes: true}))
        .filter(entry => !entry.name.startsWith('.') && !entry.isSymbolicLink())
        .map(entry => ({name: entry.name, directory: entry.isDirectory()}))
        .sort((a,b) => Number(b.directory) - Number(a.directory) || a.name.localeCompare(b.name));
}

export async function readProjectText(root: string, relative: string) {
    const file = await resolveEntry(root, relative);
    const info = await lstat(file);
    if (!info.isFile() || info.isSymbolicLink()) throw Error('Only regular files can be previewed.');
    const limitMiB = path.extname(file).toLowerCase() === '.vcd' ? VCD_LIMIT_MIB : 1;
    if (info.size > limitMiB * 1024 * 1024) throw Error(`Preview is limited to files up to ${limitMiB} MiB.`);
    const content = await readFile(file, 'utf8');
    if (content.includes('\0')) throw Error('Binary files cannot be previewed as text.');
    return content;
}
