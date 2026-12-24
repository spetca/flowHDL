import {useEffect, useMemo, useRef, useState} from "react";
import type {TFileMeta} from "../../hooks/controls/FileManagerHooks.ts";
import {samePath} from "../../lib/RtlTrace.ts";
import RtlEditor from "./RtlEditor.tsx";

type Props = {
    status: import("../../lib/HdlStatus.ts").HdlStatus;
    files: TFileMeta[];
    selection?: string[];
    label: (path: string[]) => string;
    show: (path: string[]) => void;
    generating: boolean;
    refresh: () => void;
};

export default function LinkedHdl({status,files, selection, label, show, generating, refresh}: Props) {
    const key = JSON.stringify(selection ?? []);
    // Keep the exact clicked line and file when the graph echoes an HDL selection.
    const [choice, choose] = useState<{file: TFileMeta; key: string}>();
    useEffect(() => { if (choice && choice.key !== key) choose(undefined); }, [key, choice]);
    const explicit = choice?.key === key && files.includes(choice.file) ? choice.file : undefined;
    const linked = selection && files.find(f => f.trace?.some(t => samePath(t.path, selection)));
    const file = explicit ?? linked ?? files[0];
    const focus = useMemo(() => !explicit && linked ? JSON.parse(key) as string[] : undefined, [key, explicit, linked]);

    if (!file) return <div role="status" className="m-auto p-5 text-sm text-[var(--muted)]">
        {generating || status==="Checking HDL…" ? status : <>
            <p>{status==="HDL unverified" ? "Files changed or the export map is missing or invalid. Generate HDL replaces matching files." : status==="HDL out of date" ? "The graph changed. Update HDL to refresh the links." : "Generate HDL to link this design to Verilog."}</p>
            <button className="mt-3 text-cyan" onClick={refresh}>{status==="HDL out of date" ? "Update HDL" : "Generate HDL"}</button>
        </>}
    </div>;

    return <>
        {selection && !linked && <p role="status" className="px-3 py-2 text-xs text-[var(--muted)]">
            No linked Verilog for {label(selection)}.
        </p>}
        <RtlEditor key={file.fileName} file={file} files={files} focus={focus} label={label} beside
            open={next => choose({file:next,key})}
            show={path => {
                choose({file,key:JSON.stringify(path)});
                show(path);
            }} />
    </>;
}

export function PaneDivider({width, resize, horizontal=false, label="Resize graph and HDL"}: {label?:string; width:number; horizontal?:boolean; resize:(value:number)=>void}) {
    const drag = useRef<DOMRect>();
    const adjust = (value:number) => resize(Math.min(70,Math.max(30,Math.round(value))));
    return <div role="separator" aria-label={label} aria-orientation={horizontal ? "horizontal" : "vertical"}
        aria-valuemin={30} aria-valuemax={70} aria-valuenow={width} tabIndex={0}
        className={`shrink-0 touch-none bg-[var(--border)] hover:bg-cyan focus:bg-cyan ${horizontal ? "h-1 cursor-row-resize" : "w-1 cursor-col-resize"}`}
        onPointerDown={event => {
            drag.current=event.currentTarget.parentElement!.getBoundingClientRect();
            event.currentTarget.setPointerCapture(event.pointerId);
        }}
        onPointerMove={event => {
            const rect=drag.current;
            if (rect) adjust(100*(horizontal ? (event.clientY-rect.top)/rect.height : (event.clientX-rect.left)/rect.width));
        }}
        onLostPointerCapture={()=>{drag.current=undefined;}}
        onDoubleClick={()=>resize(50)}
        onKeyDown={event=>{
            const [decrease,increase]=horizontal ? ["ArrowUp","ArrowDown"] : ["ArrowLeft","ArrowRight"];
            if (event.key===decrease || event.key===increase) {
                event.preventDefault();
                adjust(width+(event.key===decrease ? -3 : 3));
            }
        }} />;
}
