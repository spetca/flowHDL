const PY_KEYWORDS = new Set(["False","None","True","and","as","assert","async","await","break","class","continue","def","del","elif","else","except","finally","for","from","global","if","import","in","is","lambda","nonlocal","not","or","pass","raise","return","try","while","with","yield"]);

export const sanitizeIdentifier = (name: string): string => {
    let result = name.replace(/[^a-zA-Z0-9_]/gu, "_").replace(/^(\d)/, "_$1") || "_unnamed";
    if (PY_KEYWORDS.has(result)) result += "_";
    return result;
};
export const signalName = (nodeId: string, portId: string) => sanitizeIdentifier(`${nodeId}_${portId}`);

/** Keep legacy recording keys for scripts, but do not duplicate them in signal watch. */
export function preferReadableSignals<T>(signals: Record<string, T>, probes: readonly {runtimeName: string; aliasName?: string}[]): Record<string, T> {
    const hidden = new Set(probes.filter(p => p.aliasName && p.aliasName !== p.runtimeName &&
        Object.prototype.hasOwnProperty.call(signals, p.aliasName)).map(p => p.runtimeName));
    return Object.fromEntries(Object.entries(signals).filter(([name]) => !hidden.has(name)));
}
