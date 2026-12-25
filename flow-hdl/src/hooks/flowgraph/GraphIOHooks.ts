import {useCallback, useRef, useState} from "react";
import {digest} from "../../lib/RtlTrace.ts";
import {restoreExampleLayout} from "../../lib/ExampleLayout.ts";
import {projectFileIdentity} from "../../lib/ProjectFileIdentity.ts";
import {restoreProjectTests} from "../../lib/ProjectTests.ts";
import {createFlowProject} from "../../lib/FlowFormat.ts";
import type {TFlowProject, TModuleConfig} from "../../types/TModuleConfig.ts";
import type {TTest} from "../../types/TTest.ts";

export type OpenProject = {
    document: TFlowProject | TModuleConfig;
    tests: TTest[];
    path: string | null;
    source?: string;
    fileDigest?: string;
    view?: {explorer: boolean; library: boolean; viewport?: import("reactflow").Viewport};
    example?: string;
};

export async function prepareProject(source: string, content: string): Promise<OpenProject> {
    const {projectPath, parsed: {document}} = projectFileIdentity(source, content);
    const tests = restoreProjectTests(document.tests ?? []);
    await restoreExampleLayout(document.graph, !!document.libraryLink?.generator);
    const path = window.electronAPI ? projectPath : null;
    return {source, path, document, tests, fileDigest: path ? await digest(content) : undefined};
}

export async function createProject(name: string, parent: string): Promise<OpenProject> {
    const document = createFlowProject(name, [], []);
    const content = JSON.stringify(document, null, 2);
    const path = await window.electronAPI?.createProject(parent, name, content) ?? null;
    return {document, path, tests: [], fileDigest: path ? await digest(content) : undefined};
}

export async function rememberProject(path: string) {
    const api = window.electronAPI;
    if (!api) return;
    try {
        const existing = (await api.getPreferences()).recentProjects ?? [];
        await api.setPreferences({recentProjects: [path, ...existing.filter(p => p !== path)].slice(0, 8)});
    } catch (error) {
        // An unavailable preference store must not turn a successful save into a failed save.
        console.warn("Could not update recent projects", error);
    }
}

/** Prepare a complete destination before asking the departing editor to flush.
 * A slower, superseded request must never save, reset, or mount a different project. */
export function useProjectNavigation() {
    const latest = useRef(0);
    const active = useRef(0);
    const [session, setSession] = useState<{id: number; project: OpenProject | null}>({id: 0, project: null});
    const navigate = useCallback(async (read: () => Promise<OpenProject | null>, leave?: () => Promise<boolean>) => {
        // Native file pickers may resolve after this editor has been replaced.
        if (session.id !== active.current) return false;
        const id = ++latest.current;
        const project = await read();
        if (id !== latest.current) return false;
        if (leave && !await leave()) return false;
        if (id !== latest.current) return false;
        active.current = id;
        setSession({id, project});
        const recent = project?.path ?? project?.source;
        if (recent) void rememberProject(recent);
        return true;
    }, [session.id]);
    return {session, navigate};
}

export type Navigate = ReturnType<typeof useProjectNavigation>["navigate"];

export async function chooseProject(open: (path: string, content?: string) => Promise<boolean>) {
    if (window.electronAPI) {
        const path = await window.electronAPI.openFileDialog({filters: [{name: "Flow Project", extensions: ["flow", "json"]}]});
        if (path) await open(path);
        return;
    }
    const picker = document.createElement("input");
    picker.type = "file";
    picker.accept = ".flow,.json";
    const file = await new Promise<File | undefined>(resolve => {
        picker.onchange = () => resolve(picker.files?.[0]);
        picker.oncancel = () => resolve(undefined);
        picker.click();
    });
    if (file) await open(file.name, await file.text());
}
