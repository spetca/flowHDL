import React, {useEffect, useId, useRef, useState} from "react";
import {searchBlocks, type BlockSearchEntry} from "../../lib/BlockSearch.ts";

export default function BlockSearch({entries, x, y, onSelect, onClose}: {
    entries: BlockSearchEntry[]; x: number; y: number;
    onSelect: (id: string) => void; onClose: () => void;
}) {
    const [query, setQuery] = useState("");
    const [active, setActive] = useState(0);
    const listId = useId();
    const list = useRef<HTMLDivElement>(null);
    const results = searchBlocks(entries, query);
    const index = Math.min(active, Math.max(0, results.length - 1));
    useEffect(() => {
        list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({block: "nearest"});
    }, [index, query]);
    return <div className="absolute inset-0 z-50 overflow-hidden" onPointerDown={onClose}>
        <div role="dialog" aria-label="Insert block" className="absolute flex max-h-full w-80 max-w-full flex-col rounded border border-border bg-[var(--surface)] p-2 text-sm text-[var(--text)] shadow-xl"
            style={{left: x, top: y}} onPointerDown={event => event.stopPropagation()}
            onDoubleClick={event => event.stopPropagation()} onKeyUp={event => event.stopPropagation()}
            onBlur={event => {if (!event.currentTarget.contains(event.relatedTarget)) onClose();}}
            onKeyDown={event => {
                event.stopPropagation();
                if (event.key === "Escape") {event.preventDefault(); onClose();}
                if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                    event.preventDefault();
                    setActive(results.length ? (index + (event.key === "ArrowDown" ? 1 : -1) + results.length) % results.length : 0);
                }
                if (event.key === "Enter") {event.preventDefault(); if (results[index]) onSelect(results[index].id);}
            }}>
            <input autoFocus role="combobox" aria-label="Find blocks" aria-expanded="true" aria-controls={listId}
                aria-autocomplete="list" aria-activedescendant={results[index] ? `${listId}-${index}` : undefined}
                value={query} onChange={event => {setQuery(event.target.value); setActive(0);}}
                placeholder="Find blocks or modules…"
                className="w-full rounded border border-border bg-[var(--canvas)] px-3 py-2 outline-none focus:border-cyan" />
            <div id={listId} ref={list} role="listbox" aria-label="Matching blocks" className="mt-2 max-h-52 overflow-y-auto">
                {results.map((entry, itemIndex) => <div key={entry.id} id={`${listId}-${itemIndex}`} role="option"
                    aria-selected={index === itemIndex} onPointerDown={event => event.preventDefault()}
                    onClick={() => onSelect(entry.id)}
                    className={`cursor-pointer rounded px-2 py-2 ${index === itemIndex ? "bg-cyan/10 ring-1 ring-inset ring-cyan/40" : "hover:bg-cyan/5"}`}>
                    <div className="flex justify-between gap-2"><span>{entry.name}</span><span className="text-xs opacity-60">{entry.category}</span></div>
                    <div className="truncate text-xs opacity-70" title={entry.description}>{entry.description}</div>
                </div>)}
                {!results.length && <p role="status" className="p-2">No matching blocks.</p>}
            </div>
            <p className="mt-2 text-xs opacity-70">↑↓ select · Enter insert · Esc cancel</p>
        </div>
    </div>;
}
