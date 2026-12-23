import {useCallback, useEffect, useMemo, useRef, useState} from 'react'
import type {ModuleFolder} from '../../types/ModuleLibrary.ts'
import type {TLibraryDescriptor} from '../../types/TLibraryProps.ts'
import {emitter} from '../../events/Emitter.ts'

function describe(folders: ModuleFolder[]) {
    return folders.flatMap(({path, modules}) => modules.map(({file, relative, name, tests}): TLibraryDescriptor => ({
        // Only an opaque key goes into browser drag data.
        id: crypto.randomUUID(), name, description: file,
        source: {folder:path, file, relative, tests}, icon:'', isCore:false,
    })))
}

export function useModuleFolders(editing: boolean) {
    const api = window.electronAPI
    const [folders, setFolders] = useState<ModuleFolder[]>([])
    const entries = useMemo(() => describe(folders), [folders])
    const [busy, setBusy] = useState(false)
    const request = useRef(0)
    const refresh = useCallback(async (action?: 'add' | 'remove', folder?: string) => {
        if (!api) return
        const id = ++request.current
        setBusy(true)
        try {
            if (action === 'add' && !await api.addModuleFolders()) return
            if (action === 'remove' && folder) await api.removeModuleFolder(folder)
            const next = await api.scanModuleFolders()
            if (request.current !== id) return
            setFolders(next)
        } catch (error) {
            if (request.current === id)
                emitter.emit('toast', {type:'error', message:'Could not refresh module folders. ' + String(error)})
        } finally {
            if (request.current === id) setBusy(false)
        }
    }, [api])
    useEffect(() => {
        if (editing) void refresh()
        return () => { request.current++ }
    }, [editing, refresh])
    return {folders, entries, busy, refresh}
}

export type ModuleFolders = ReturnType<typeof useModuleFolders>
