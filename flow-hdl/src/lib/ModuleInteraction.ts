type ModuleData = {graph?: unknown; libraryLink?: {generator?: unknown; state?: string}};

export function moduleDoubleClickAction(data: ModuleData, readOnly = false) {
    if (data.graph && data.libraryLink?.state === 'linked' && data.libraryLink.generator && !readOnly) return 'configure';
    return data.graph ? 'open' : 'inspect';
}

export function isViewLibraryShortcut(event: {key: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean}) {
    if (event.altKey || event.shiftKey) return false;
    const key = event.key.toLowerCase();
    return ((event.metaKey || event.ctrlKey) && key === 'l') ||
        (event.ctrlKey && !event.metaKey && key === 'm');
}
