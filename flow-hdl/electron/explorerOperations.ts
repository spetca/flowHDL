import {lstat, realpath, link, unlink, mkdir, writeFile, readFile} from 'node:fs/promises';
import {createHash, randomUUID} from 'node:crypto';
import path from 'node:path';
import type {ExplorerOperation, ExplorerHistory} from '../src/types/ExplorerOperation.ts';

type Move = {from:string; to:string; fingerprint:string};
type History = {undo:Move[]; redo:Move[]};
const histories = new Map<string, History>();
let pending: Promise<unknown> = Promise.resolve();

function inside(root:string, target:string) {
    const rel = path.relative(root,target);
    return rel !== '' && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

async function resolve(root:string, relative:string) {
    if (!relative || path.isAbsolute(relative) || relative.split(/[\\/]/).some(part=>part==='..' || part.startsWith('.flow-recovery')))
        throw Error('Choose a file inside the open folder.');
    const file = path.resolve(root,relative);
    if (!inside(root,file)) throw Error('Path is outside the open folder.');
    const parent = await realpath(path.dirname(file));
    if (parent !== root && !inside(root,parent)) throw Error('Symlink leaves the open folder.');
    return path.join(parent,path.basename(file));
}

async function fingerprint(file:string) {
    const stat = await lstat(file);
    if (!stat.isFile() || stat.isSymbolicLink()) throw Error('Only regular files are supported; folders and symlinks are protected.');
    if (stat.size > 32*1024*1024) throw Error('Explorer operations currently support files up to 32 MiB.');
    return `${stat.dev}:${stat.ino}:${createHash('sha256').update(await readFile(file)).digest('hex')}`;
}

async function move(operation:Move, protectedPaths:string[]) {
    for (const file of [operation.from,operation.to]) {
        if (await realpath(path.dirname(file)) !== path.dirname(file)) throw Error('Parent directory changed; operation cancelled.');
    }
    if (protectedPaths.includes(operation.from) || protectedPaths.includes(operation.to))
        throw Error('Close this file first. The active project must be closed or switched before moving it.');
    if (await fingerprint(operation.from) !== operation.fingerprint) throw Error('File changed outside Explorer; operation cancelled.');
    // Exclusive hard-link creation cannot overwrite an occupied destination.
    await link(operation.from,operation.to);
    try {await unlink(operation.from);} catch (error) {
        await unlink(operation.to);
        throw error;
    }
}

/** Session-local undo; deleted bytes remain in explicit recovery storage across restarts. */
export function explorerOperation(root:string, operation:ExplorerOperation, protectedPaths:string[] = []):Promise<ExplorerHistory> {
    const execute = async () => {
        const base = await realpath(root);
        const protectedFiles = await Promise.all(protectedPaths.map(async file=> {
            try {return await realpath(file);} catch {return path.resolve(file);}
        }));
        const history = histories.get(base) ?? {undo:[],redo:[]};
        histories.set(base,history);
        if (operation.kind === 'undo' || operation.kind === 'redo') {
            const stack = history[operation.kind];
            const entry = stack.at(-1);
            if (!entry) throw Error(`Nothing to ${operation.kind}.`);
            await move(entry,protectedFiles);
            stack.pop();
            history[operation.kind === 'undo' ? 'redo' : 'undo'].push({...entry,from:entry.to,to:entry.from});
        } else {
            const file = await resolve(base,operation.relative);
            if (protectedFiles.includes(file)) throw Error('Close this file first; the active project is protected.');
            let entry:Move;
            if (operation.kind === 'rename') {
                if (!operation.name.trim() || /[\\/\x00]/.test(operation.name) || operation.name==='.' || operation.name==='..' || operation.name.startsWith('.'))
                    throw Error('Use a non-hidden filename without path separators.');
                entry = {from:file,to:path.join(path.dirname(file),operation.name),fingerprint:await fingerprint(file)};
                await move(entry,protectedFiles);
            } else {
                const recovery = path.join(base,'.flow-recovery');
                try {await mkdir(recovery);} catch(error) {if ((error as NodeJS.ErrnoException).code!=='EEXIST') throw error;}
                const stat = await lstat(recovery);
                if (!stat.isDirectory() || stat.isSymbolicLink()) throw Error('Recovery directory is not a regular directory.');
                const stored = path.join(recovery,randomUUID());
                await writeFile(`${stored}.json`,JSON.stringify({originalPath:file,createdAt:new Date().toISOString()}),{flag:'wx'});
                if (operation.kind === 'create') {
                    await writeFile(file,'',{flag:'wx'});
                    entry = {from:stored,to:file,fingerprint:await fingerprint(file)};
                } else {
                    entry = {from:file,to:stored,fingerprint:await fingerprint(file)};
                    await move(entry,protectedFiles);
                }
            }
            history.undo.push({...entry,from:entry.to,to:entry.from});
            history.redo = [];
            if (history.undo.length>100) history.undo.shift();
        }
        return {canUndo:history.undo.length>0,canRedo:history.redo.length>0};
    };
    const result = pending.then(execute,execute);
    pending = result.catch(()=>{});
    return result;
}
