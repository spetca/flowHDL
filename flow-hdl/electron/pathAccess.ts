import {lstatSync, realpathSync} from 'node:fs'
import path from 'node:path'

// Remember the target of a native selection. Reject links added below it,
// including dangling links that would redirect a write to a new file.
export class PathAccess {
    private roots = new Map<string, string>()
    private files = new Set<string>()

    folder(directory: string) {
        // Saved runs return canonical paths, including /private/var on macOS.
        const real = realpathSync(directory)
        this.roots.set(path.resolve(directory), real)
        this.roots.set(real, real)
        return directory
    }

    file(filename: string) {
        if (/\.flow$/i.test(filename)) this.folder(path.dirname(filename))
        else this.files.add(path.resolve(filename))
        return filename
    }

    check(filename: string, directory = false) {
        if (typeof filename !== 'string' || !path.isAbsolute(filename)) throw Error('Expected absolute path')
        const target = path.resolve(filename)
        if (!directory && this.files.has(target) && !lstatSync(target,{throwIfNoEntry:false})?.isSymbolicLink()) return target
        for (const [root, real] of this.roots) {
            const relative = path.relative(root, target)
            if (path.isAbsolute(relative) || relative.split(path.sep)[0] === '..') continue
            if (realpathSync(root) !== real) throw Error('Project location changed')
            let current = root
            for (const part of relative.split(path.sep)) {
                current = path.join(current,part)
                if (lstatSync(current,{throwIfNoEntry:false})?.isSymbolicLink()) throw Error('Unexpected link in project')
            }
            return target
        }
        throw Error('Choose this file or folder in Flow first')
    }
}
