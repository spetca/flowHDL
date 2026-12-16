type DisplayPort = {dataType?: string; parallelization?: number; fractionBits?: number};
import type {TReactFlowNode} from "../types/TReactFlowNode.ts";
import {subsystemPrefix} from "./HierarchyIdentity.ts";
import {sanitizeIdentifier} from "./SignalNames.ts";
import {exactFixed} from "./ScriptCapture.ts";

/** Display selection only; integers have no separate scaled representation. */
export function displayedSignalValue(raw: string, actual: string | undefined, mode: 'raw' | 'actual'): string {
    return mode === 'actual' ? actual ?? raw : raw;
}

/** Subsystem wires observe the child's boundary signal, not a nonexistent parent alias. */
export function subsystemOutputSignal(node: TReactFlowNode, handle: string): string | undefined {
    if (!node.data.graph) return undefined;
    const ports = node.data.outputPorts;
    const index = ports.findIndex(port => port.id === handle);
    if (index < 0) return undefined;
    const ref = ports[index].boundaryRef;
    const boundaries = node.data.graph.nodes.filter(child => child.data.id === "outPort");
    const boundary = ref ? boundaries.find(child => child.id === ref.nodeId)
        : boundaries.flatMap(child => child.data.inputPorts.map(() => child))[index];
    return boundary ? subsystemPrefix([node.id]) + sanitizeIdentifier(boundary.data.name || boundary.id) : undefined;
}

/** Presentation only: read physical HDL samples, never evaluate graph behavior. */
export function inspectSignal(base: string, port: DisplayPort, signals: Record<string, number | string> | null) {
    const lanes = port.parallelization ?? 1;
    const complex = port.dataType === "complex";
    const fraction = port.fractionBits ?? 0;
    let observed = false;
    let nonzero = false;
    let approximate = false;
    const component = (name: string, interpreted: boolean) => {
        const value = signals?.[name];
        if (typeof value === "string" && /^-?\d+$/.test(value)) {
            observed = true;
            nonzero ||= BigInt(value) !== 0n;
            return interpreted ? exactFixed(value, fraction) : BigInt(value).toString();
        }
        if (typeof value !== "number") return "?";
        if (value === undefined || !Number.isFinite(value)) return "?";
        observed = true;
        nonzero ||= value !== 0;
        const unsafe = !Number.isSafeInteger(value);
        approximate ||= unsafe;
        if (!unsafe) return interpreted ? exactFixed(String(value), fraction) : String(value);
        const shown = interpreted ? value / 2 ** fraction : value;
        return unsafe ? `${shown < 0 ? "-" : ""}≈${Math.abs(shown)}` : String(shown);
    };
    const values = (interpreted: boolean) => Array.from({length: lanes}, (_, lane) => {
        const suffix = lanes > 1 ? `_${lane}` : "";
        if (!complex) return component(base + suffix, interpreted);
        const re = component(base + "_re" + suffix, interpreted);
        const im = component(base + "_im" + suffix, interpreted);
        return `${re}${im.startsWith("-") ? "" : "+"}${im}j`;
    });
    const raw = values(false);
    const scaled = fraction > 0 ? values(true) : undefined;
    if (!observed) return undefined;
    const format = (items: string[], compact: boolean) => lanes === 1 ? items[0]
        : `[${(compact ? items.slice(0, 4) : items).join(", ")}${compact && lanes > 4 ? `, … +${lanes - 4} lanes` : ""}]`;
    return {
        nonzero,
        raw: format(raw, true),
        interpreted: scaled ? format(scaled, true) : undefined,
        detail: raw.map((value, lane) => `${lanes > 1 ? `Lane ${lane}: ` : ""}raw ${value}${scaled ? `; value ${scaled[lane]}` : ""}`).join("\n")
            + (approximate ? "\n≈ Browser numeric precision exceeded; these values are not exact." : ""),
    };
}
