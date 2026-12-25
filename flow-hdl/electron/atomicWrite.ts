import {createHash, randomUUID} from 'node:crypto'
import {constants, promises as fs} from 'node:fs'
import {dirname, join, resolve} from 'node:path'

const pending = new Map<string, Promise<void>>()

// Poll the path, since many editors replace the file on save. Cache only the
// last fingerprint. Saving always checks the current bytes after staging.
let last: {file: string; stamp: string; digest: string} | undefined
export async function projectDigest(file: string, fresh = false): Promise<string | null> {
    const info = await fs.lstat(file, {bigint: true}).catch(error => {
        if (error.code !== 'ENOENT') throw error
        return null
    })
    if (!info) return null
    if (!info.isFile()) throw Error('Expected a regular project file')
    const stamp = [info.ino, info.size, info.mtimeNs, info.ctimeNs].join(':')
    if (!fresh && last?.file === file && last.stamp === stamp) return last.digest
    const digest = createHash('sha256').update(await fs.readFile(file)).digest('hex')
    last = {file, stamp, digest}
    return digest
}

async function replace(file: string, content: string, expected?: string | null) {
    const parent = dirname(file)
    await fs.mkdir(parent, {recursive:true})
    const existing = await fs.lstat(file).catch(error => {
        if (error.code !== 'ENOENT') throw error
        return undefined
    })
    if (existing) {
        if (!existing.isFile()) throw Error('Can only replace a regular file')
        // A writable folder does not imply permission to edit every file in it.
        await fs.access(file, constants.W_OK)
    }

    // Stage on the same filesystem. A failed write or rename leaves the original intact.
    const temporary = join(parent, '.flow-write-' + randomUUID())
    const handle = await fs.open(temporary, 'wx', existing ? 0o600 : 0o666)
    try {
        try {
            await handle.writeFile(content, 'utf8')
            if (existing) await handle.chmod(existing.mode & 0o777)
            await handle.sync()
        } finally {
            await handle.close()
        }
        if (expected !== undefined && await projectDigest(file, true) !== expected)
            throw Error('Project changed on disk. Reload the graph or keep your edits.')
        if (expected === null) {
            // Restore a missing file only if nobody has already recreated it.
            await fs.link(temporary, file)
            await fs.unlink(temporary)
        } else {
            await fs.rename(temporary, file)
        }
    } catch (error) {
        await fs.unlink(temporary).catch(() => {})
        throw error
    }
}

/** Keep request order for a document without blocking independent exports. */
export function writeFileAtomic(file: string, content: string, expected?: string | null): Promise<void> {
    const target = resolve(file)
    const key = process.platform === 'win32' ? target.toLowerCase() : target
    const previous = pending.get(key) ?? Promise.resolve()
    const write = previous.then(() => replace(target, content, expected))
    const settled = write.then(() => {}, () => {})
    pending.set(key, settled)
    settled.then(() => {
        if (pending.get(key) === settled) pending.delete(key)
    })
    return write
}
