import {portFormat} from "./SignalType.ts";
import type {IPort} from "../interfaces/IPort.ts";
import type {TReactFlowNode} from "../types/TReactFlowNode.ts";
import {subsystemPrefix} from "./HierarchyIdentity.ts";
import {signalName, sanitizeIdentifier} from "./SignalNames.ts";
import {exactFixed, type SignalProbe} from "./ScriptCapture.ts";

/** Display selection only; integers have no separate scaled representation. */
export function displayedSignalValue(raw: string, actual: string | undefined, mode: 'raw' | 'actual'): string {
    return mode === 'actual' ? actual ?? raw : raw;
}

/** Subsystem wires observe the child's boundary signal, not a nonexistent parent alias. */
function outputBoundary(node: TReactFlowNode, handle: string) {
    if (!node.data.graph) return undefined;
    const ports = node.data.outputPorts;
    const index = ports.findIndex(port => port.id === handle);
    if (index < 0) return undefined;
    const ref = ports[index].boundaryRef;
    const boundaries = node.data.graph.nodes.filter(child => child.data.id === "outPort");
    const boundary = ref ? boundaries.find(child => child.id === ref.nodeId)
        : boundaries.flatMap(child => child.data.inputPorts.map(() => child))[index];
    return boundary
}

export function indexProbes(probes: readonly SignalProbe[]) {
    const ports = new Map<string, Map<string,string>>()
    for (const probe of probes) {
        const key = JSON.stringify([...probe.nodePath, probe.direction, probe.portId])
        const pins = ports.get(key) ?? new Map<string,string>()
        pins.set(probe.physicalHandle.slice(probe.portId.length), probe.runtimeName)
        ports.set(key, pins)
    }
    return ports
}

export function wirePins(index:ReturnType<typeof indexProbes>, path:string[], node:TReactFlowNode, handle:string) {
    const boundary = outputBoundary(node,handle)
    const key = boundary ? [...path,node.id,boundary.id,"input",boundary.data.inputPorts[0]?.id]
        : [...path,node.id,"output",handle]
    return index.get(JSON.stringify(key))
}

// Recordings made before probe identities were saved.
export function legacyWireName(node:TReactFlowNode, handle:string, label?:string) {
    const boundary = outputBoundary(node,handle)
    if (boundary) return subsystemPrefix([node.id]) + sanitizeIdentifier(boundary.data.name || boundary.id)
    if (label) return sanitizeIdentifier(label)
    return node.data.id === "inPort" ? sanitizeIdentifier(node.data.name || node.id) : signalName(node.id,handle)
}

/** Presentation only: read physical HDL samples, never evaluate graph behavior. */
export function inspectSignal(base: string | Map<string,string>, port: Pick<IPort, "signal">, signals: Record<string, number | string> | null) {
    const {parallelization: lanes, dataType, fractionBits: fraction} = portFormat(port);
    const complex = dataType === "complex";
    let observed = false;
    let nonzero = false;
    let approximate = false;
    const component = (name: string, interpreted: boolean) => {
        const key = typeof base === "string" ? base + name : base.get(name)
        if (key === undefined) return "?"
        const value = signals?.[key];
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
        if (!complex) return component(suffix, interpreted);
        const re = component("_re" + suffix, interpreted);
        const im = component("_im" + suffix, interpreted);
        return `${re}${im.startsWith("-") ? "" : "+"}${im}j`;
    });
    const raw = values(false);
    const scaled = fraction !== 0 ? values(true) : undefined;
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
