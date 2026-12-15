export type SynthesisReport = {
    resources: Record<string, number>; cells: Record<string, number>; toolVersion: string;
    sourceFingerprint: string; warnings: string[]; log: string; unmappedMemoryCells: number;
};
export type SynthesisResult = {report: SynthesisReport; snapshot: string; target: string};

/** Treat imported reports as data, never as executable stimulus or module IR. */
export function parseSynthesisReport(text: string): SynthesisResult {
    if (new TextEncoder().encode(text).length > 1024 * 1024) throw Error('Report exceeds the 1 MiB import limit');
    const value = JSON.parse(text);
    const counts = (v: unknown): boolean => !!v && typeof v === 'object' && !Array.isArray(v)
        && Object.values(v).every(n => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0);
    if (!value || value.format !== 'flow-utilization' || value.formatVersion !== 1
        || value.target !== 'xc7' || !counts(value.resources) || !counts(value.cells)
        || !['logicLUTs','flipFlops','blockRAM18','blockRAM36','DSP48'].every(key => key in value.resources)
        || typeof value.toolVersion !== 'string' || typeof value.log !== 'string'
        || typeof value.sourceFingerprint !== 'string' || !/^sha256:[a-f0-9]{64}$/.test(value.sourceFingerprint)
        || !Array.isArray(value.warnings) || !value.warnings.every((w: unknown) => typeof w === 'string')
        || !Number.isSafeInteger(value.unmappedMemoryCells) || value.unmappedMemoryCells < 0
        || (value.editorSnapshot !== undefined && typeof value.editorSnapshot !== 'string')) {
        throw Error('Not a supported Flow utilization report');
    }
    // Ignore persisted stale flags: compare the current graph instead.
    return {report: value, target: value.target, snapshot: value.editorSnapshot ?? ''};
}
