/** Renderer-safe paths accepted by the native filesystem bridge on every platform. */
export function generatedDirectory(projectPath: string, legacy = false): string {
    const normalized = projectPath.replaceAll('\\', '/');
    const separator = normalized.lastIndexOf('/');
    if (separator < 0) throw Error('Expected a full project file path');
    return `${normalized.slice(0, separator)}/${legacy ? 'generated' : 'hdl'}`;
}
