import {ExternalLink, X} from 'lucide-react'
import type {ModuleFolders} from '../../hooks/controls/useModuleFolders.ts'
import type {TLibraryDescriptor} from '../../types/TLibraryProps.ts'

type Props = {
    library: ModuleFolders
    query: string
    items: TLibraryDescriptor[]
    onDragStart: (event: React.DragEvent, key: string) => void
    openSource: (file: string) => void
}

const basename = (path: string) => path.split(/[\\/]/).filter(Boolean).at(-1) || path

export default function CustomModules({library, query, items, onDragStart, openSource}: Props) {
    return library.folders.map(folder => {
        const entries = items.filter(item => item.source?.folder === folder.path)
        if (query && !entries.length) return null
        const name = basename(folder.path)
        const duplicate = library.folders.some(other => other !== folder && basename(other.path) === name)
        return <div key={folder.path} className="module-folder">
            <details open key={query ? 'matches' : 'all'}>
                <summary title={folder.path}>{duplicate ? folder.path : name} ({entries.length})</summary>
                {!entries.length && !folder.issues.length && <p>No modules found</p>}
                {folder.issues.length > 0 && <p role="status" title={folder.issues.join('\n')}>
                    {folder.issues[0]}{folder.issues.length > 1 && ' (+' + (folder.issues.length - 1) + ')'}
                </p>}
                {entries.map(({id, name, source}) => source && (
                    <div key={id} data-library-card className="custom-module" title={source.file}
                        draggable onDragStart={event => onDragStart(event, id)}>
                        <div className="library-name">{name}</div>
                        <div className="module-file">{source.relative}</div>
                        <button title="Open source project and its testbenches"
                            aria-label={'Open source project ' + source.relative}
                            onClick={() => openSource(source.file)}>
                            {source.tests > 0 && <span>{source.tests} {source.tests === 1 ? "test" : "tests"}</span>}
                            <ExternalLink size={13}/>
                        </button>
                    </div>
                ))}
            </details>
            <button className="remove-folder" disabled={library.busy} title="Remove from library. Files stay on disk."
                aria-label={'Remove module folder ' + folder.path} onClick={() => void library.refresh('remove', folder.path)}>
                <X size={14}/>
            </button>
        </div>
    })
}
