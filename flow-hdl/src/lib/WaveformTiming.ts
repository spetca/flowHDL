export type WaveformTiming = {
    version: 1;
    kind: 'clock' | 'settle';
    samplePhase: 'pre_edge' | 'post_edge' | 'settled';
    sampleCount: number;
    firstSampleFs: string;
    sampleIntervalFs: string;
};

/** Optional inert metadata. Imported/old VCDs must never receive guessed clocks. */
export function readWaveformTiming(content: string): WaveformTiming | undefined {
    const end = content.indexOf('$enddefinitions');
    if (end < 0) return undefined;
    const header = content.slice(0, end);
    const matches = [...header.matchAll(/\$comment flow-timing ([^$]{1,1024}) \$end/g)];
    if (matches.length !== 1) return undefined;
    try {
        const value = JSON.parse(matches[0][1]);
        if (!value || value.version !== 1 || !['clock', 'settle'].includes(value.kind)
            || (value.kind === 'clock' ? !['pre_edge','post_edge'].includes(value.samplePhase) : value.samplePhase !== 'settled')
            || !Number.isSafeInteger(value.sampleCount) || value.sampleCount < 0
            || typeof value.firstSampleFs !== 'string' || !/^\d{1,30}$/.test(value.firstSampleFs)
            || typeof value.sampleIntervalFs !== 'string' || !/^[1-9]\d{0,29}$/.test(value.sampleIntervalFs)) return undefined;
        return {version:1,kind:value.kind,samplePhase:value.samplePhase,sampleCount:value.sampleCount,
            firstSampleFs:value.firstSampleFs,sampleIntervalFs:value.sampleIntervalFs};
    } catch {return undefined;}
}

/** Exact physical timestamp of a zero-based recorded sample, not a resampled trace. */
export function sampleTimestampFs(timing: WaveformTiming, index: number): bigint {
    if (!Number.isSafeInteger(index) || index < 0 || index >= timing.sampleCount) throw Error('Sample index is outside this capture');
    return BigInt(timing.firstSampleFs) + BigInt(index) * BigInt(timing.sampleIntervalFs);
}
