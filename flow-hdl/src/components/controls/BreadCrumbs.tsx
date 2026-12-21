import React, {useLayoutEffect, useRef, useState} from "react";
import {Pencil} from "lucide-react";
import type {TBreadCrumbsProps} from "../../types/TBreadCrumbsProps.ts";
import {blockNameError} from "../../lib/BlockNames.ts";

type Props = TBreadCrumbsProps & {name: string; rename?: (name: string) => void};

export const BreadCrumbs = ({breadCrumbs, removeBreadCrumb, name, rename}: Props) => {
    const [draft, setDraft] = useState<string | null>(null);
    const bar = useRef<HTMLElement>(null);
    const editing = draft !== null && !!rename;
    const parent = breadCrumbs.at(-2);
    const error = draft === null ? null : !/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(draft)
        ? "Start with a letter or underscore. Use only letters, numbers and underscores."
        : parent && blockNameError(draft, parent.savedNodes, breadCrumbs.at(-1)?.subsystemNodeId);
    useLayoutEffect(() => {
        if (bar.current) bar.current.scrollLeft = bar.current.scrollWidth;
    }, [name, editing]);

    return <div className="flex min-w-0 flex-col items-start gap-1">
        <nav ref={bar} aria-label="Hierarchy breadcrumb"
            className="nodrag nopan nowheel flex items-center gap-1 overflow-x-auto rounded-lg border border-border bg-[var(--surface)] p-1 shadow-sm"
            style={{maxWidth:"min(60vw, 100%)"}}>
            {breadCrumbs.slice(0,-1).map((crumb, level) => <React.Fragment key={level}>
                <button onClick={() => removeBreadCrumb(level)} title={crumb.moduleName}
                    className="max-w-56 shrink-0 truncate rounded px-3 py-2 text-xs hover:bg-cyan/10">
                    {crumb.moduleName}
                </button>
                <span aria-hidden="true" className="text-[var(--muted)]">/</span>
            </React.Fragment>)}
            {editing ? <input autoFocus aria-label="Verilog module name" aria-invalid={!!error}
                aria-describedby={error ? "module-name-error" : undefined}
                className="shrink-0 rounded border border-cyan bg-[var(--canvas)] px-2 py-1.5 text-xs aria-invalid:border-red-400"
                style={{width:Math.min(36, Math.max(12, draft.length+3))+'ch'}}
                value={draft} onChange={event=>setDraft(event.target.value)}
                onFocus={event=>event.target.select()}
                onBlur={()=>{if (!error) rename(draft); setDraft(null);}}
                onKeyDown={event=>{
                    event.stopPropagation();
                    if (event.nativeEvent.isComposing) return;
                    if (event.key==='Escape') {event.preventDefault(); setDraft(null);}
                    if (event.key==='Enter' && !error) {event.preventDefault(); rename(draft); setDraft(null);}
                }}/>
            : <button aria-current="page" disabled={!rename} onClick={()=>setDraft(name)}
                title={rename ? 'Rename '+name : name}
                className="flex max-w-64 shrink-0 items-center gap-2 rounded px-3 py-2 text-xs text-cyan enabled:hover:bg-cyan/10">
                <span className="truncate">{name}</span>
                {rename && <Pencil size={12} aria-hidden="true"/>}
            </button>}
        </nav>
        {editing && error && <span role="alert" id="module-name-error" className="max-w-64 rounded bg-panel p-2 text-xs text-[var(--danger)]">{error}</span>}
    </div>;
};
