import {useEffect, useState} from "react";
import {FolderOpen, RefreshCw} from "lucide-react";
import {ExplorerTree} from "./ExplorerTree.tsx";

import type {TCenterTab} from "../../types/TCenterTab.ts";
import {parsePlotDocument} from "../../lib/NativePlots.ts";
import {parseSavedRun} from "../../lib/SavedRun.ts";
import {emitter} from "../../events/Emitter.ts";

type OpenTab = (tab: TCenterTab) => void;
type DirectoryProps = {root: string; protectedPaths:string[]; onOpenTab: OpenTab; onOpenGraph: (path: string, view?: 'graph' | 'json') => Promise<boolean>};

const normalizePath = (value: string) => value.replaceAll("\\", "/").replace(/\/$/, "");
const parentPath = (value: string) => normalizePath(value).slice(0, normalizePath(value).lastIndexOf("/"));
const joinPath = (root: string, relative: string) => `${normalizePath(root)}/${relative}`;

function Directory({root, protectedPaths, onOpenTab, onOpenGraph}: DirectoryProps) {
    const [error, setError] = useState("");
    const open = async (relativePath: string, view: "default" | "json" | "graph" = "default") => {
        const name = relativePath.split('/').at(-1)!;
        try {
            const graphPath = joinPath(root, relativePath);
            if (view === 'json' && /\.flow$/i.test(name)) {
                await onOpenGraph(graphPath,'json');
                setError('');
                return;
            }
            if (view === "graph" || (view === "default" && /\.flow$/i.test(name))) {
                if (!await onOpenGraph(graphPath)) throw Error('Could not open this file as a Flow graph');
                setError('');
                return;
            }
            const content = await window.electronAPI!.readProjectText(root, relativePath);
            const filePath = joinPath(root, relativePath);
            let savedManifest = false;
            if (name === 'manifest.json') {
                try {savedManifest = JSON.parse(content)?.format === 'flow-script-run';} catch { /* Ordinary malformed JSON still opens as editable text. */ }
            }
            if (savedManifest) {
                const directory = parentPath(filePath);
                const run = parseSavedRun(await window.electronAPI!.readSavedRun(directory));
                onOpenTab({id: `saved:${directory}`, kind: 'saved-run', label: `${run.name} · saved run`, path: directory, run});
                setError('');
                return;
            }
            if (name.toLowerCase().endsWith(".vcd")) {
                onOpenTab({id: `vcd:${filePath}`, kind: "vcd", label: name, content});
                setError("");
                return;
            }
            if (name.endsWith(".flowplot")) {
                onOpenTab({id: `plot:${filePath}`, kind: "plot", label: name,
                    testName: name, plots: parsePlotDocument(content)});
                setError("");
                return;
            }
            onOpenTab({
                id: `file:${filePath}`, kind: "hdl", label: view === 'json' ? `${name} · JSON` : name,
                file: {fileName: name, fileContent: content}, filePath,
                readOnly: /^sim\/([^/]+)\/(?:\1\.py$|results\/)/i.test(relativePath) || /\.flow$/i.test(name) || /\.ir\.json$/i.test(name),
            });
            setError("");
        } catch (error) { setError(String(error)); }
    };

    return <><ExplorerTree root={root} protectedPaths={protectedPaths} onOpen={open}/>
        {error && <p role="alert" className="break-words px-3 py-2 text-xs text-red-500">{error}</p>}
    </>;
}

export default function ProjectFiles({projectPath, protectedPaths = [], onOpenTab, onOpenGraph, refreshToken}: {
    protectedPaths?: string[];
    projectPath: string | null;
    onOpenTab: OpenTab;
    onOpenGraph: (path: string, view?: 'graph' | 'json') => Promise<boolean>;
    refreshToken: string;
}) {
    const projectRoot = projectPath ? parentPath(projectPath) : "";
    const [root, setRoot] = useState(projectRoot);
    const [revision, setRevision] = useState(0);
    const [error, setError] = useState("");

    useEffect(() => { if (projectRoot) setRoot(projectRoot); }, [projectRoot]);
    useEffect(() => setRevision(value => value + 1), [refreshToken]);
    useEffect(() => {
        const refresh = () => setRevision(value => value + 1);
        emitter.on('project_files_changed', refresh);
        return () => emitter.off('project_files_changed', refresh);
    }, []);

    const chooseFolder = async () => {
        const selected = await window.electronAPI?.openDirectoryDialog(root || undefined);
        if (selected) { setRoot(normalizePath(selected)); setError(""); }
    };

    if (!window.electronAPI?.listProjectEntries) {
        return <p className="px-3 py-3 text-xs text-gray-500">Filesystem browsing requires the desktop app.</p>;
    }

    return <section aria-label="Filesystem explorer" className="flex min-h-0 flex-1 flex-col">
        <div className="flex items-center gap-1 border-b border-border px-2 py-2">
            <button onClick={chooseFolder} title="Open any folder" className="rounded p-1.5 text-gray-500 hover:bg-white/5 hover:text-cyan">
                <FolderOpen className="h-3.5 w-3.5" />
            </button>
            <button onClick={() => setRevision(value => value + 1)} disabled={!root} title="Refresh folder"
                className="rounded p-1.5 text-gray-500 hover:bg-white/5 hover:text-cyan disabled:opacity-30">
                <RefreshCw className="h-3.5 w-3.5" />
            </button>
            <span className="ml-1 min-w-0 flex-1 truncate font-mono text-[10px] text-gray-500" title={root || "No folder open"}>
                {root || "Open a folder…"}
            </span>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto py-1 custom-scrollbar">
            {!root ? <p className="px-3 py-3 text-xs leading-relaxed text-gray-500">Open any folder on this computer, or save the Flow project to begin beside it.</p>
                : <Directory key={`${root}:${revision}`} root={root} protectedPaths={protectedPaths} onOpenTab={onOpenTab} onOpenGraph={onOpenGraph} />}
            {error && <p role="alert" className="px-3 py-2 text-xs text-red-500">{error}</p>}
        </div>
    </section>;
}
