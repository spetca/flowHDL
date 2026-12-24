import type {TFileMeta} from "../hooks/controls/FileManagerHooks.ts";
import type {IPort} from "../interfaces/IPort.ts";
import {portFormat} from "./SignalType.ts";

export type Origin = {line: number; path: string[]; port?: string; signal?: string; kind: "source" | "alias" | "instance" | "declaration"};
export const mapName = "flow.rtlmap";
export const samePath = (a: string[], b: string[]) => a.length === b.length && a.every((id, i) => id === b[i]);

export async function digest(value: string) {
    const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
    return Array.from(new Uint8Array(bytes), n => n.toString(16).padStart(2, "0")).join("");
}

/** Identify a design in saved files. Ports count as stated before 0.8, so that results saved then still match. */
export async function designDigest(designKey: string) {
    const asSaved = (key: string, value: unknown) => {
        if (key !== "inputPorts" && key !== "outputPorts") return value;
        return (value as Pick<IPort, "signal">[]).map(port => Object.fromEntries(
            Object.entries({...port, ...portFormat(port)}).sort(([a], [b]) => a < b ? -1 : 1)));
    };
    return digest(JSON.stringify(JSON.parse(designKey), asSaved));
}

export async function saveTrace(files: TFileMeta[], designKey: string) {
    const design = await designDigest(designKey);
    const entries = await Promise.all(files.filter(f => f.trace).map(async file => ({
        name: file.fileName, sha256: await digest(file.fileContent), trace: file.trace,
    })));
    return {fileName: mapName, fileContent: JSON.stringify({version: 1, design, entries})};
}

export async function restoreTrace(files: TFileMeta[]) {
    const meta = files.find(file => file.fileName === mapName);
    if (!meta) return;
    try {
        const map = JSON.parse(meta.fileContent);
        if (map.version !== 1 || !Array.isArray(map.entries) || typeof map.design !== "string") return;
        const validated = new Map<string,TFileMeta>();
        for (const file of files) {
            const entry = map.entries.find((e: {name: string}) => e?.name === file.fileName);
            if (!file.fileName.endsWith(".v") || !Array.isArray(entry?.trace)
                || entry.sha256 !== await digest(file.fileContent)) continue;
            const count = file.fileContent.split("\n").length;
            if (!entry.trace.every((t: Origin) => t && Number.isInteger(t.line) && t.line > 0 && t.line <= count
                && Array.isArray(t.path) && t.path.length && t.path.every(id => typeof id === "string")
                && ["source", "alias", "instance", "declaration"].includes(t.kind))) continue;
            file.trace = entry.trace;
            file.designHash = map.design;
            validated.set(file.fileName,file);
        }
        if (validated.size === map.entries.length && map.entries.every((e:{name:string})=>validated.has(e.name))) {
            for (const file of validated.values()) file.completeExport=true;
        }
    } catch { /* A missing or corrupt map leaves ordinary source browsing available. */ }
}
