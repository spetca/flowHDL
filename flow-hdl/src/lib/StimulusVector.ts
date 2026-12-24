/** Bounded stimulus shorthand, not Python execution or a graph simulator. */
const LIMIT = 100_000;
export function parseStimulusVector(raw: string, scale = 1, signalUnits = scale !== 1): {values: number[]; error: string | null} {
    try {
        let text = raw.trim();
        if (!text) return {values: [], error: null};
        if (text.startsWith("[") && text.endsWith("]")) text = text.slice(1, -1).trim();
        text = text.replace(/^np\./, "");
        const number = (token: string) => {
            if (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(token.trim())) throw Error("Expected a numeric value.");
            const value = Number(token);
            if (!Number.isFinite(value)) throw Error("Values must be finite.");
            return value;
        };
        const count = (value: number) => {
            if (!Number.isInteger(value) || value < 1 || value > LIMIT) throw Error(`Use 1–${LIMIT.toLocaleString("en-US")} samples.`);
            return value;
        };
        const range = (start: number, end: number, step: number, inclusive: boolean) => {
            if (step === 0) throw Error("Range step cannot be zero.");
            const distance = (end - start) / step;
            const length = inclusive ? Math.floor(distance) + 1 : Math.ceil(distance);
            return Array.from({length: count(length)}, (_, i) => start + i * step);
        };
        let values: number[];
        const call = text.match(/^(ones|zeros|full|arange|linspace)\(([^)]*)\)(.*)$/);
        if (call) {
            const args = call[2].split(",").map(number);
            const [a, b, c] = args;
            switch (call[1]) {
                case "ones": case "zeros":
                    if (!(args.length === 1 || (args.length === 2 && a === 1))) throw Error("Use ones(N) or zeros(N).");
                    values = Array(count(args.length === 2 ? b : a)).fill(call[1] === "ones" ? 1 : 0); break;
                case "full":
                    if (args.length !== 2) throw Error("Use full(N, value).");
                    values = Array(count(a)).fill(b); break;
                case "arange":
                    if (args.length < 1 || args.length > 3) throw Error("Use arange(start, stop, step).");
                    values = range(args.length === 1 ? 0 : a, args.length === 1 ? a : b, c ?? 1, false); break;
                default:
                    if (args.length !== 3) throw Error("Use linspace(start, stop, N).");
                    values = Array.from({length: count(c)}, (_, i) => a + (b-a) * i / Math.max(1, c-1));
            }
            let rest = call[3].trim();
            while (rest) {
                const op = rest.match(/^([*/+-])\s*([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)(.*)$/i);
                if (!op) throw Error("Unsupported trailing expression.");
                const n = number(op[2]);
                if (op[1] === "/" && n === 0) throw Error("Cannot divide by zero.");
                values = values.map(v => op[1] === "*" ? v*n : op[1] === "/" ? v/n : op[1] === "+" ? v+n : v-n);
                rest = op[3].trim();
            }
        } else if (text.includes(":")) {
            const args = text.split(":").map(number);
            if (args.length !== 2 && args.length !== 3) throw Error("Use start:end or start:step:end.");
            values = range(args[0], args.at(-1)!, args.length === 3 ? args[1] : args[0] <= args[1] ? 1 : -1, true);
        } else {
            if (/(^|,)\s*(,|$)/.test(text)) throw Error("Missing value in list.");
            const tokens = text.split(/[\s,]+/);
            count(tokens.length);
            values = tokens.map(number);
        }
        const unsafe = "Samples must fit JavaScript's exact integer range; use Python for wider values.";
        if (signalUnits) {
            // A larger number was already rounded when it was read, also if its raw integer is small.
            if (values.some(v => Math.abs(v) > Number.MAX_SAFE_INTEGER)) throw Error(unsafe);
            // Match the nearest-even quantization in experiments._raw.
            values = values.map(value => {
                const raw = value * scale;
                const lower = Math.floor(raw);
                if (raw - lower === 0.5 && lower % 2 === 0) return lower;
                const rounded = Math.round(raw);
                return rounded === 0 ? 0 : rounded;
            });
        } else if (values.some(v => !Number.isInteger(v))) {
            throw Error("Raw samples must be integers. Use Signal values for fractional inputs.");
        }
        if (values.some(v => !Number.isSafeInteger(v))) throw Error(unsafe);
        return {values, error: null};
    } catch (error) {
        return {values: [], error: error instanceof Error ? error.message : "Invalid vector."};
    }
}

/** Explicit complex samples or {re:[...],im:[...]}; no eval or Python execution. */
export function parseComplexStimulusVector(raw: string, scale = 1, signalUnits = scale !== 1): {real: number[]; imaginary: number[]; error: string | null} {
    const fail = (error: string) => ({real: [], imaginary: [], error});
    const text = raw.trim();
    if (text.startsWith("{")) {
        try {
            const value = JSON.parse(text);
            if (Object.keys(value).sort().join() !== "im,re" || !Array.isArray(value.re) || !Array.isArray(value.im) ||
                value.re.some((item: unknown) => typeof item !== "number") || value.im.some((item: unknown) => typeof item !== "number")) {
                return fail('Use {"re":[1,2],"im":[3,4]} with numeric arrays.');
            }
            const re = parseStimulusVector(JSON.stringify(value.re), scale, signalUnits);
            const im = parseStimulusVector(JSON.stringify(value.im), scale, signalUnits);
            if (re.error || im.error) return fail(re.error ?? im.error!);
            if (re.values.length !== im.values.length) return fail("Real and imaginary vectors must have equal lengths.");
            return {real: re.values, imaginary: im.values, error: null};
        } catch { return fail('Use valid JSON: {"re":[1,2],"im":[3,4]}.'); }
    }
    // Real shorthand remains valid; missing imaginary components are explicitly zero.
    if (!/[ij]/i.test(text.replace(/linspace/gi, ""))) {
        const parsed = parseStimulusVector(text, scale, signalUnits);
        return {real: parsed.values, imaginary: parsed.values.map(() => 0), error: parsed.error};
    }
    const body = text.replace(/^\[/, "").replace(/\]$/, "").trim();
    const tokens = body.split(",");
    if (tokens.length > LIMIT) return fail(`Use at most ${LIMIT} samples.`);
    const real: number[] = [], imaginary: number[] = [];
    const number = "[+-]?(?:\\d+\\.?\\d*|\\.\\d+)(?:e[+-]?\\d+)?";
    const pair = new RegExp(`^(${number})([+-](?:(?:\\d+\\.?\\d*|\\.\\d+)(?:e[+-]?\\d+)?)?)[ij]$`, "i");
    const onlyImaginary = new RegExp(`^(${number}|[+-]?)[ij]$`, "i");
    for (const token of tokens) {
        const compact = token.trim().replace(/\s*([+-])\s*/g, "$1");
        const both = compact.match(pair), im = compact.match(onlyImaginary);
        const imaginaryText = both?.[2] ?? im?.[1];
        const r = parseStimulusVector(both?.[1] ?? (im ? "0" : compact), scale, signalUnits);
        const i = parseStimulusVector(imaginaryText === undefined ? "0" : ["", "+", "-"].includes(imaginaryText) ? `${imaginaryText}1` : imaginaryText, scale, signalUnits);
        if (r.error || i.error || r.values.length !== 1 || i.values.length !== 1) return fail("Use comma-separated samples such as 1+2j, 3-4j, 5.");
        real.push(r.values[0]); imaginary.push(i.values[0]);
    }
    return {real, imaginary, error: null};
}
