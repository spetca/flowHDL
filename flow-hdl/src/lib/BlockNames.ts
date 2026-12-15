import {sanitizeIdentifier} from './SignalNames.ts';

type NamedNode = {id: string; data: {name?: string}};

export function blockNameError(name: string, nodes: readonly NamedNode[], nodeId?: string): string | null {
    if (!name.trim()) return 'Block name must not be empty.';
    const key = sanitizeIdentifier(name);
    return nodes.some(node => node.id !== nodeId && sanitizeIdentifier(node.data.name ?? node.id) === key)
        ? `Block name "${name}" is already used in this graph (including HDL-safe spelling).` : null;
}

export function uniqueBlockName(name: string, nodes: readonly NamedNode[]): string {
    const base = name.trim() || 'Block';
    let candidate = base;
    for (let serial = 1; blockNameError(candidate, nodes); serial++) candidate = `${base}_${serial}`;
    return candidate;
}
