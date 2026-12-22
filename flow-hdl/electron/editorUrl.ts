import {fileURLToPath} from 'node:url'

// Electron and Node may spell the same Windows short path with ~ or %7E.
// Caller separately verifies the exact BrowserWindow and its main frame.
export function matchesEditorUrl(raw: string, expected: URL): boolean {
    try {
        const actual = new URL(raw)
        if (expected.protocol !== 'file:') {
            return actual.href.split('#')[0] === expected.href.split('#')[0]
        }
        return actual.protocol === 'file:' && actual.host === expected.host &&
            actual.search === expected.search && fileURLToPath(actual) === fileURLToPath(expected)
    } catch {
        return false
    }
}
