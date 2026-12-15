import type {TTest} from '../types/TTest.ts';

/** Preserve identity across reopen/rename; legacy or duplicate IDs get fresh identities. */
export function restoreProjectTests(tests: Array<{id?: string; name: string; script: string}>): TTest[] {
    const seen = new Set<string>();
    return tests.map(test => {
        const id = typeof test.id === 'string' && /^[a-zA-Z0-9_-]{1,80}$/.test(test.id) && !seen.has(test.id) ? test.id : crypto.randomUUID();
        seen.add(id);
        return {id, name: test.name, script: test.script, status: 'idle', clocks: null, errorMsg: null,
            metadata: null, plots: null, quiet: false};
    });
}
