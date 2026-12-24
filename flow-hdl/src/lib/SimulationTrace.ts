import type {TBatchResult, TSimulationStep} from "../hooks/simulation/SimulationHooks.ts";

/** Raw integer traces stay exact through the browser's JSON parser. */
export type Sample = string;
export type WaveFormat = "dec" | "hex" | "bin";

export function formatSample(value: Sample, format: WaveFormat): string {
    if (format === "dec") return value;
    const integer = BigInt(value);
    if (format === "bin") return integer.toString(2);
    const hex = integer.toString(16).toUpperCase();
    return hex.padStart(2, "0");
}

export function sampleRange(values: Sample[]): [Sample, Sample] {
    let low = BigInt(values[0]), high = low;
    for (const value of values) {
        const n = BigInt(value);
        if (n < low) low = n;
        if (n > high) high = n;
    }
    return [low.toString(), high.toString()];
}

/** Append hardware observations once. Only readers that need waveforms build columns. */
export class StepHistory {
    private rows: TSimulationStep[] = [];
    private firstSample = 0;

    append(samples: TSimulationStep[], metadata: Omit<TBatchResult, "clocks" | "signals" | "interpreted">): TBatchResult {
        this.rows.push(...samples);
        // Discard the oldest portion in chunks, so stepping at the limit is still cheap.
        if (this.rows.length > 100_000) {
            this.rows = this.rows.slice(10_000);
            this.firstSample += 10_000;
        }
        const rows = this.rows;
        const clocks = rows.length;
        // Hold the snapshot length fixed when later steps append to the same buffer.
        function columns<T>(read: (row: TSimulationStep) => Record<string,T> | undefined) {
            const result: Record<string,T[]> = Object.create(null);
            for (let i = 0; i < clocks; ++i) {
                const record = read(rows[i]);
                if (!record) continue;
                for (const [name, value] of Object.entries(record)) {
                    if (i === 0) result[name] = [];
                    if (result[name]?.length !== i) throw Error("Incomplete observation for " + name);
                    result[name].push(value);
                }
            }
            if (Object.values(result).some(values => values.length !== clocks)) throw Error("Incomplete simulation trace");
            return result;
        }
        let raw: TBatchResult["signals"] | undefined;
        let interpreted: TBatchResult["interpreted"];
        return {
            ...metadata, clocks, firstSample: this.firstSample,
            get signals() { return raw ??= columns(row => row.signals); },
            get interpreted() { return interpreted ??= columns(row => row.interpreted); },
        };
    }
}

/** Project a single recorded clock without copying or resampling the trace. */
export function traceRow<T>(columns: Record<string, T[]>, index: number): Record<string, T> {
    return Object.fromEntries(Object.entries(columns).map(([name, values]) => [name, values[index]]));
}
