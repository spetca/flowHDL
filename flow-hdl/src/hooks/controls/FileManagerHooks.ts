import {useCallback, useEffect, useRef, useState} from "react";
import {saveTrace, restoreTrace, type Origin} from "../../lib/RtlTrace.ts";
import {captureDesignKey} from "../../lib/ScriptCapture.ts";
import {Edge} from "reactflow";
import {TReactFlowNode} from "../../types/TReactFlowNode.ts";
import {getFlowGraphJson} from "../../lib/ModuleGeneration.ts";
import {apiDiagnostics, formatApiError} from "../../lib/ApiDiagnostics.ts";
import {emitter} from "../../events/Emitter.ts";
import {generatedDirectory} from "../../lib/ProjectPaths.ts";
import {API_BASE} from "../../lib/ApiBase.ts";

export type TFileMeta = {
    exportDir?: string
    fileName: string
    fileContent: string
    trace?: Origin[]
    designHash?: string
    completeExport?: boolean
}

export const fileManagerHooks = (nodes: TReactFlowNode[], edges: Edge[], moduleName: string, projectPath: string | null = null) => {
    const [generatedFiles, setGeneratedFiles] = useState<TFileMeta[]>([]);
    const [selectedFile, setSelectedFile] = useState<TFileMeta | null>(null);
    const [isDrawerOpen, setIsDrawerOpen] = useState<boolean>(false);
    const [isGenerating, setIsGenerating] = useState<boolean>(false);
    const [generationError, setGenerationError] = useState<string | null>(null);
    const pendingUnsavedExport = useRef<{source: string; files: TFileMeta[]} | null>(null);

    const inFlight = useRef(false);
    const generateHDL = useCallback(async () => {
        const moduleConfig = getFlowGraphJson(moduleName, nodes, edges);
        if (inFlight.current) return;
        inFlight.current=true;
        setIsGenerating(true);
        pendingUnsavedExport.current = null;
        setGenerationError(null);

        try {
            const response = await fetch(`${API_BASE}/api/generate-hdl/`, {
                method: "POST",
                headers: {"Content-Type": "application/json"},
                body: JSON.stringify({module: moduleConfig, language: "amaranth"}),
            });

            const result = await response.json();

            if (!response.ok || !result.success) {
                emitter.emit("compiler_diagnostics", apiDiagnostics(result));
                throw new Error(formatApiError(result, response.status));
            }
            emitter.emit("compiler_diagnostics", []);

            const files: TFileMeta[] = result.files.map((f: {filename: string, content: string, trace?: Origin[]}) => ({
                fileName: f.filename,
                fileContent: f.content, trace: f.trace,
            }));

            const artifacts = files.some(f => f.trace)
                ? [...files, await saveTrace(files, captureDesignKey(moduleConfig))] : files;
            if (artifacts !== files) await restoreTrace(artifacts);
            setGeneratedFiles(files);
            pendingUnsavedExport.current = projectPath ? null : {source: captureDesignKey(moduleConfig), files: artifacts};
            setSelectedFile(files[0]);
            setIsDrawerOpen(true);

            // Write to project's hdl/ directory if we have a project path
            if (projectPath && window.electronAPI) {
                const generatedDir = generatedDirectory(projectPath)
                await window.electronAPI.ensureDirectory(generatedDir)
                // Replace this export's files only; never erase unrelated user
                // files or historical snapshots from the generated directory.
                await Promise.all(artifacts.map(f =>
                    window.electronAPI!.writeFile(`${generatedDir}/${f.fileName}`, f.fileContent)
                ))
            }

            return files.find(file => file.fileName === moduleName.replaceAll(" ", "_") + ".v");
        } catch (err: any) {
            const msg = err?.message ?? String(err);
            setGenerationError(msg);
            console.error("HDL generation failed:", msg);

            // Fall back to showing the JSON so the user isn't left with nothing
            const jsonFile: TFileMeta = {
                fileName: `${moduleName}.ir.json`,
                fileContent: JSON.stringify(getFlowGraphJson(moduleName, nodes, edges), null, 2),
            };
            setGeneratedFiles([jsonFile]);
            setSelectedFile(jsonFile);
            setIsDrawerOpen(true);
        } finally {
            inFlight.current=false;
            setIsGenerating(false);
        }
    }, [nodes, edges, moduleName, projectPath]);

    const toggleFileDrawer = useCallback(() => {
        setIsDrawerOpen((prev: boolean) => !prev);
        if (!isDrawerOpen) {
            setSelectedFile(null);
        }
    }, [isDrawerOpen]);

    // When projectPath is first established (e.g. user saves after generating from an example),
    // flush any in-memory generated files to the new project's hdl/ directory.
    useEffect(() => {
        const pending = pendingUnsavedExport.current;
        pendingUnsavedExport.current = null;
        if (!projectPath || !window.electronAPI || !pending || pending.source !== captureDesignKey(getFlowGraphJson(moduleName, nodes, edges))) return;
        const generatedDir = generatedDirectory(projectPath);
        window.electronAPI.ensureDirectory(generatedDir).then(() =>
            Promise.all(pending.files.map(f =>
                window.electronAPI!.writeFile(`${generatedDir}/${f.fileName}`, f.fileContent)
            ))
        ).catch(error => setGenerationError('Could not save generated files: '+String(error)));
    // Only re-run when projectPath changes, not when generatedFiles updates.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [projectPath]);

    // Recheck saved Verilog after editor saves and when returning from external tools.
    useEffect(() => {
        const api = window.electronAPI;
        const files = generatedFiles.filter(f => f.completeExport);
        if (!api || !projectPath || isGenerating || !files.length) return;
        const dir = generatedDirectory(projectPath);
        let disposed = false;
        const verify = async () => {
            const matches = await Promise.all(files.map(async f => {
                try { return await api.readFile((f.exportDir ?? dir) + '/' + f.fileName) === f.fileContent; }
                catch { return false; }
            }));
            if (!disposed && !matches.every(Boolean)) {
                setGeneratedFiles(current => current === generatedFiles
                    ? current.map(f => ({...f, completeExport:false})) : current);
            }
        };
        window.addEventListener('focus', verify);
        emitter.on('project_files_changed', verify);
        return () => {
            disposed = true;
            window.removeEventListener('focus', verify);
            emitter.off('project_files_changed', verify);
        };
    }, [generatedFiles, projectPath, isGenerating]);

    const restoreGeneratedFiles = useCallback(async (projPath: string | null) => {
        pendingUnsavedExport.current = null;
        setGeneratedFiles([]);
        setSelectedFile(null);
        setGenerationError(null);
        if (!projPath || !window.electronAPI) return
        let generatedDir = generatedDirectory(projPath)
        try {
            let allNames = await window.electronAPI.listDirectory(generatedDir)
            if (!allNames.some(name=>name.endsWith('.v'))) {
                generatedDir = generatedDirectory(projPath, true)
                allNames = await window.electronAPI.listDirectory(generatedDir)
            }
            // Skip hidden files (.DS_Store, etc.) — reading binary files as UTF-8 can
            // cause Promise.all to reject and silently swallow all generated files.
            const names = allNames.filter(n => !n.startsWith('.'))
            // Use allSettled so one unreadable file (e.g. a stale symlink or binary)
            // doesn't discard all the others.
            const results = await Promise.allSettled(
                names.map(async (name): Promise<TFileMeta> => ({
                    exportDir: generatedDir,
                    fileName: name,
                    fileContent: await window.electronAPI!.readFile(`${generatedDir}/${name}`),
                }))
            )
            const loaded = results
                .filter((r): r is PromiseFulfilledResult<TFileMeta> => r.status === 'fulfilled')
                .map(r => r.value)
            await restoreTrace(loaded);
            if (loaded.length > 0) setGeneratedFiles(loaded)
        } catch {
            // hdl/ doesn't exist yet — that's fine on first open
        }
    }, [])

    return {
        generatedFiles,
        selectedFile,
        isDrawerOpen,
        isGenerating,
        generationError,
        generateHDL,
        toggleFileDrawer,
        setSelectedFile,
        restoreGeneratedFiles,
    };
};
