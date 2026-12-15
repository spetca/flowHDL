import {VCD_LIMIT_MIB} from './SimulationLimits.ts';

/** Upstream uses numeric timestamps, but preserves wide vector values as BigInt/hex. */
export function validateVcd(content: string): string {
    if (new TextEncoder().encode(content).length > VCD_LIMIT_MIB * 1024 * 1024) throw Error(`VCD viewer is limited to ${VCD_LIMIT_MIB} MiB per capture.`);
    if (!/\$enddefinitions\s+\$end/.test(content) || !/\$var\s/.test(content)) throw Error('Not a supported VCD: missing signal definitions.');
    for (const match of content.matchAll(/(?:^|\s)#(\d+)(?=\s|$)/g)) {
        if (BigInt(match[1]) > BigInt(Number.MAX_SAFE_INTEGER)) throw Error('VCD timestamps exceed the viewer’s exact integer range.');
    }
    return content;
}
