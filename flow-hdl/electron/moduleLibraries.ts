import {lstat, readdir, readFile, realpath} from 'node:fs/promises'
import path from 'node:path'
import type {ModuleFolder} from '../src/types/ModuleLibrary.ts'

const excluded = new Set(['node_modules', 'dist', 'dist-electron', '__pycache__', 'results', 'venv'])
const candidate = (name: string) => /\.(flow|json)$/i.test(name) && !/\.ir\.json$/i.test(name)

export function libraryRoots(value: unknown): string[] {
    return Array.isArray(value) ? value.filter(p => typeof p === 'string' && path.isAbsolute(p)) : []
}

export async function addLibraryRoots(current: string[], selected: string[]) {
    const roots = new Set(current)
    for (const folder of selected) {
        const canonical = await realpath(folder)
        if (!(await lstat(canonical)).isDirectory()) throw Error('Choose a library folder.')
        roots.add(canonical)
    }
    return [...roots]
}

// Recheck the canonical location on every read. A directory or file may have
// been replaced by a link since the native picker or the last refresh.
async function checkLocation(file: string) {
    if (await realpath(file) !== file) throw Error('Library location changed. Choose the folder again.')
}

async function readDesign(file: string) {
    await checkLocation(file)
    const info = await lstat(file)
    if (!info.isFile() || info.size > 32 * 1024 * 1024) throw Error('Expected a project file up to 32 MiB.')
    const data = JSON.parse(await readFile(file, 'utf8'))
    if (!data || (data.format && !['flow-project','flow-ir'].includes(data.format)) ||
        typeof data.name !== 'string' || !data.name.trim() || typeof data.id !== 'string' ||
        !Array.isArray(data.graph?.nodes) || !Array.isArray(data.graph?.edges)) throw Error('Invalid Flow design.')
    return data
}

// Return only catalog metadata. Fetch one independent snapshot on insertion.
export async function scanModuleFolders(roots: string[]): Promise<ModuleFolder[]> {
    const visited = new Set<string>()
    const folders: ModuleFolder[] = []
    for (const root of roots) {
        const folder: ModuleFolder = {path:root, modules:[], issues:[]}
        folders.push(folder)
        const pending = [root]
        while (pending.length) {
            const dir = pending.pop()!
            if (visited.has(dir)) continue
            try {
                await checkLocation(dir)
                const entries = await readdir(dir, {withFileTypes:true})
                visited.add(dir)
                for (const entry of entries) {
                    if (entry.name.startsWith('.') || entry.isSymbolicLink()) continue
                    const file = path.join(dir, entry.name)
                    if (entry.isDirectory() && !excluded.has(entry.name)) pending.push(file)
                    if (!entry.isFile() || !candidate(entry.name)) continue
                    const relative = path.relative(root, file)
                    try {
                        const design = await readDesign(file)
                        folder.modules.push({name:design.name, file, relative,
                            tests:Array.isArray(design.tests) ? design.tests.length : 0})
                    } catch {
                        // Unrelated JSON is common in source repositories.
                        if (/\.flow$/i.test(file)) folder.issues.push('Could not load ' + relative)
                    }
                }
            } catch {
                folder.issues.push(dir === root ? 'Folder unavailable' : 'Could not read ' + path.relative(root, dir))
            }
        }
        folder.modules.sort((a,b) => a.name.localeCompare(b.name) || a.relative.localeCompare(b.relative))
    }
    return folders
}

export async function readModuleSource(roots: string[], root: string, relative: string) {
    if (!roots.includes(root) || typeof relative !== 'string' || path.isAbsolute(relative) ||
        !candidate(relative) || relative.split(/[\\/]/).some(part => !part || part.startsWith('.') || excluded.has(part))) {
        throw Error('Choose a module from an added library folder.')
    }
    const file = path.resolve(root, relative)
    if (path.relative(root, file) !== relative) throw Error('Invalid module location.')
    const {tests, simState, ...design} = await readDesign(file)
    return JSON.stringify(design)
}
