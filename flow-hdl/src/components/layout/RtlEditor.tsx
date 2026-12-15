import {useEffect, useState} from "react";
import Editor from "@monaco-editor/react";
import type {editor} from "monaco-editor";
import type {TFileMeta} from "../../hooks/controls/FileManagerHooks.ts";
import {samePath} from "../../lib/RtlTrace.ts";
import {useTheme} from "../../context/ThemeContext.tsx";

type Props = {
    beside?: boolean;
    file: TFileMeta;
    files: TFileMeta[];
    focus?: string[];
    open: (file: TFileMeta, path?: string[]) => void;
    show: (path: string[]) => void;
    label: (path: string[]) => string;
};

export default function RtlEditor({beside, file, files, focus, open, show, label}: Props) {
    const {theme} = useTheme();
    const [view, setView] = useState<editor.IStandaloneCodeEditor>();
    const [line, setLine] = useState(1);
    const current = files.includes(file);
    const origins = current ? file.trace ?? [] : [];
    const linksAt = (row:number) => Array.from(new Map(origins.filter(t => t.line === row)
        .map(t=>[JSON.stringify(t.path), t])).values());
    const targets = linksAt(line);
    const selected = targets[0]?.path;
    const hits = selected ? origins.filter(t => samePath(t.path, selected)) : [];

    useEffect(() => {
        if (!view || !current || !focus) return;
        const matches = file.trace?.filter(t => samePath(t.path, focus)) ?? [];
        const lines = file.fileContent.split("\n");
        const first = matches.find(t => t.kind === "source" && /^\s*assign\b/.test(lines[t.line - 1])) ?? matches[0];
        if (!first) return;
        view.setPosition({lineNumber: first.line, column: 1});
        view.revealLineInCenter(first.line);
        setLine(first.line);
    }, [view, file, focus, current]);

    useEffect(() => {
        if (!view || !selected) return;
        const marks = view.createDecorationsCollection(hits.map(t => ({
            range: {startLineNumber: t.line, startColumn: 1, endLineNumber: t.line, endColumn: 1},
            options: {isWholeLine: true, className: "rtl-origin", linesDecorationsClassName: "rtl-origin-bar"},
        })));
        return () => marks.clear();
    }, [view, selected, file]);

    useEffect(() => {
        if (!view || !current) return;
        const marks = view.createDecorationsCollection(file.trace!.map(t => ({
            range: {startLineNumber: t.line, startColumn: 1, endLineNumber: t.line, endColumn: 1},
            options: {linesDecorationsClassName: "rtl-linked", linesDecorationsTooltip: beside ? "Click to show the block" : "Ctrl/Cmd-click the line to show its block"},
        })));
        return () => marks.clear();
    }, [view, current, file, beside]);

    useEffect(() => {
        if (!view || !current) return;
        const listener = view.onMouseDown(event => {
            const row = event.target.position?.lineNumber;
            if (!row || !event.event.leftButton || !(beside || event.event.ctrlKey || event.event.metaKey)) return;
            setLine(row);
            const links = linksAt(row);
            if (links.length === 1) show(links[0].path);
        });
        return () => listener.dispose();
    }, [view, current, origins, show, beside]);

    const move = (step: number) => {
        const index = hits.findIndex(t => t.line === line);
        const next = hits[(index + step + hits.length) % hits.length];
        view?.setPosition({lineNumber: next.line, column: 1});
        view?.revealLineInCenter(next.line);
    };

    return <>
        <div className="flex flex-wrap items-center gap-2 border-b border-border bg-[var(--surface)] px-3 py-2 text-xs">
            <select aria-label="Generated Verilog" value={file.fileName} className="min-w-0 max-w-full bg-[var(--surface)] text-[var(--text)]"
                onChange={e => open(files.find(f => f.fileName === e.target.value)!)}>
                {(current ? files : [file]).map(f => <option key={f.fileName}>{f.fileName}</option>)}
            </select>
            {!current ? <span>Design or export changed. Generate HDL again to trace blocks.</span>
                : targets.length ? <>
                    {targets.map(t => <button key={JSON.stringify(t.path)} className="truncate text-cyan"
                        title={label(t.path)} onClick={() => show(t.path)}>Show block · {label(t.path)}</button>)}
                    {!beside && <span className="ml-auto whitespace-nowrap">{targets[0].kind === "alias" ? "Wire alias" :
                        targets[0].kind === "instance" ? "Module" : targets[0].kind === "declaration" ? "Declaration" : "Source"} · {hits.length} lines</span>}
                    {hits.length > 1 && <>
                        <button aria-label="Previous linked line" onClick={() => move(-1)}>↑</button>
                        <button aria-label="Next linked line" onClick={() => move(1)}>↓</button>
                    </>}
                </> : <span className="text-[var(--muted)]">{beside ? "Click a marked line to show its block" : "No block link on line "+line+". Select a linked line to show its block."}</span>}
        </div>
        <div className="min-h-0 flex-1">
            <Editor language="verilog" theme={theme === "dark" ? "vs-dark" : "light"} value={file.fileContent}
                onMount={ed => {
                    setView(ed);
                    ed.onDidChangeCursorPosition(event => setLine(event.position.lineNumber));
                }}
                options={{automaticLayout:true, folding:!beside, readOnly: true, minimap: {enabled: false}, fontSize: 13, scrollBeyondLastLine: false}} />
        </div>
    </>;
}
