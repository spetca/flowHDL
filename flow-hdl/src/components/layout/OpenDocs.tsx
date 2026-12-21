import {useEffect, useRef, useState} from "react";
import {createPortal} from "react-dom";
import "../../../../site/reference.css";

// Load the same static reference as the website, only on the first request.
let reference: Promise<Document> | undefined;
function loadReference() {
    return reference ??= import("../../../../site/reference.html?raw")
        .then(({default: source}) => new DOMParser().parseFromString(source, "text/html"));
}

export default function OpenDocs({id}: {id: string}) {
    const dialog = useRef<HTMLDialogElement | null>(null);
    const content = useRef<HTMLDivElement>(null);
    const [open, setOpen] = useState(false);
    useEffect(() => {
        if (!open) return;
        dialog.current?.showModal();
        void show();
    }, [open, id]);
    async function show() {
        try {
            const page = (await loadReference()).getElementById(id);
            if (!page?.matches("article.flow-ref")) throw Error("Missing article");
            if (content.current) content.current.replaceChildren(page.cloneNode(true));
        } catch {
            reference = undefined;
            if (content.current) content.current.textContent = "Could not load documentation for " + id;
        }
    }
    return <>
        <button type="button" className="self-start shrink-0 text-xs text-cyan hover:underline cursor-pointer"
            aria-label={"Open docs for " + id} title={"Open docs for " + id}
            onClick={event => {event.stopPropagation(); setOpen(true);}}>Open docs</button>
        {open && createPortal(<dialog className="reference-dialog" aria-label={id + " documentation"}
            ref={dialog}
            onClose={() => setOpen(false)} onKeyDown={e => e.stopPropagation()}
            onClick={e => {e.stopPropagation(); if (e.target === e.currentTarget) dialog.current?.close();}}>
            <div className="ref-bar">FlowHDL reference<button className="text-cyan" onClick={() => dialog.current?.close()}>Close</button></div>
            <div ref={content}>Loading…</div>
        </dialog>, document.body)}
    </>;
}
