/** Preserve incomplete drafts while typing; commit only whole safe integers. */
export function parseIntegerParameter(raw: string, min: number, max: number): number | null {
    const text = raw.trim();
    const value = Number(text);
    if (!/^-?\d+$/.test(text) || !Number.isSafeInteger(value)) return null;
    return Math.min(max, Math.max(min, value));
}

export function firCoefficientError(raw: string, tapCount?: number): string | null {
    const terms = raw.split(",").map(term => term.trim());
    if (tapCount === undefined) {
        if (raw.length > 8192 || terms.some(term => term.length > 96 || !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(term))) {
            return 'Enter comma-separated finite decimal values (for example: 0.25, 0.5, 0.25).';
        }
        return terms.length < 2 || terms.length > 64 ? 'Enter 2–64 coefficients; tap count follows the list.' : null;
    }
    if (terms.some(term => !/^[+-]?\d+$/.test(term))) {
        return "Enter comma-separated integers (for example: 1, -2, 3).";
    }
    if (terms.length !== tapCount) return `Expected ${tapCount} coefficients; received ${terms.length}.`;
    return null;
}
