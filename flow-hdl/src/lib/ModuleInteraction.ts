type ModuleData = {graph?: unknown; libraryLink?: {generator?: unknown; state?: string}};

export function moduleDoubleClickAction(data: ModuleData, readOnly = false) {
    if (data.graph && data.libraryLink?.state === 'linked' && data.libraryLink.generator && !readOnly) return 'configure';
    return data.graph ? 'open' : 'inspect';
}

export function isViewLibraryShortcut(event: {key: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean}) {
    return (event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'l';
}
