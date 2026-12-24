const PY_KEYWORDS = new Set(["False","None","True","and","as","assert","async","await","break","class","continue","def","del","elif","else","except","finally","for","from","global","if","import","in","is","lambda","nonlocal","not","or","pass","raise","return","try","while","with","yield"]);

export const sanitizeIdentifier = (name: string): string => {
    let result = name.replace(/[^a-zA-Z0-9_]/gu, "_").replace(/^(\d)/, "_$1");
    if (/^_*$/.test(result)) result = "_unnamed";
    result = result.replace(/^__+/, "_");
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

/** Signal Watch and vector waveforms share the same hierarchy and alias rules. */
export function visibleSignalsAt<T>(signals: Record<string,T>, probes: readonly {runtimeName: string; aliasName?: string}[], prefix: string | null) {
    const readable = preferReadableSignals(signals, probes);
    const scope = prefix ?? "";
    const visible: Record<string, T> = Object.create(null);
    const add = (name:string) => {
        if (name.startsWith(scope) && Object.hasOwn(readable,name)) visible[name.slice(scope.length)] = readable[name];
    };
    // Put boundary signals ahead of registers and other implementation details.
    for (const probe of probes) {
        if (!probe.aliasName && !probe.runtimeName.slice(scope.length).includes(".")) add(probe.runtimeName);
    }
    for (const name of Object.keys(readable)) add(name);
    return visible;
}
