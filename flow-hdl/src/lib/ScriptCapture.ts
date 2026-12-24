import {hardwareSnapshot as captureDesignKey} from "./HardwareGraph.ts";
import {upgradedGraph} from "./SignalMigration.ts";
export {captureDesignKey};

export type SignalProbe = {
    nodePath:string[]; direction:"input"|"output"; portId:string; physicalHandle:string; runtimeName:string;
}
export type ScriptCapture = {
    probeManifest?: SignalProbe[];
    id: string; clocks: number; sequential: boolean; designRevision: string;
    signals: Record<string, string[]>; designKey: string;
};
export type CaptureInspection = {capture: ScriptCapture; index: number; source?:string};

export function parseScriptCaptures(values: unknown): ScriptCapture[] {
    if (!Array.isArray(values) || values.length > 100) throw Error("Invalid script capture list.");
    return values.map(value => {
        if (!value || typeof value.id !== "string" || !Number.isInteger(value.clocks) || value.clocks < 1 || value.clocks > 100000
            || typeof value.sequential !== "boolean" || !value.signals || typeof value.signals !== "object" || Array.isArray(value.signals)
            || !value.module?.graph || typeof value.designRevision !== "string") throw Error("Invalid script capture.");
        for (const samples of Object.values(value.signals)) {
            if (!Array.isArray(samples) || samples.length !== value.clocks || samples.some(sample => typeof sample !== "string" || !/^-?\d+$/.test(sample))) throw Error("Script captures require exact decimal-string samples.");
        }
        if (value.probeManifest !== undefined && (!Array.isArray(value.probeManifest) ||
            !value.probeManifest.every((p:SignalProbe) => Array.isArray(p?.nodePath) &&
                p.nodePath.every(id => typeof id === "string") && ["input","output"].includes(p.direction) &&
                typeof p.portId === "string" && typeof p.physicalHandle === "string" &&
                p.physicalHandle.startsWith(p.portId) && typeof p.runtimeName === "string"))) {
            throw Error("Invalid recording signal map.")
        }
        return {probeManifest:value.probeManifest, id: value.id, clocks: value.clocks, sequential: value.sequential, designRevision: value.designRevision,
            signals: value.signals, designKey: captureDesignKey({...value.module, graph: upgradedGraph(value.module.graph)})};
    });
}

export function captureSnapshot(capture: ScriptCapture, index: number): Record<string, string> {
    if (!Number.isInteger(index) || index < 0 || index >= capture.clocks) throw Error("Capture cursor is outside the run.");
    return Object.fromEntries(Object.entries(capture.signals).map(([name, samples]) => [name, samples[index]]));
}

export function exactFixed(value: string, fraction: number): string {
    const raw = BigInt(value);
    if (!fraction) return raw.toString();
    // With fraction bits below zero, one step of the raw integer is more than one.
    if (fraction < 0) return (raw << BigInt(-fraction)).toString();
    const magnitude = raw < 0n ? -raw : raw;
    const denominator = 1n << BigInt(fraction);
    const remainder = magnitude % denominator;
    const tail = (remainder * 5n ** BigInt(fraction)).toString().padStart(fraction, "0").replace(/0+$/, "");
    return `${raw < 0n ? "-" : ""}${magnitude / denominator}${tail ? "." + tail : ""}`;
}
