import {useRef} from "react";
import {Link2, Unlink, Box} from "lucide-react";
import type {LibraryLink} from "../../../lib/LibrarySubsystem.ts";

type Props = {link?: LibraryLink; name: string; onDetach?: () => void};

export function LibraryBadge({link, name, onDetach}: Props) {
    const dialog = useRef<HTMLDialogElement>(null);
    const state = link?.state ?? "local";
    const badge = "absolute left-1 top-1 z-10 rounded bg-[var(--surface)] p-0.5";
    if (state !== "linked" || !onDetach) {
        const label = state === "linked" ? "Linked library module" : state === "detached" ? "Editable copy" : "Local subsystem";
        const Icon = state === "linked" ? Link2 : state === "detached" ? Unlink : Box;
        return <span data-library-state={state} title={label} role="img" aria-label={label} className={badge}>
            <Icon size={13} aria-hidden="true" />
        </span>;
    }

    return <>
        <button type="button" data-library-state="linked" aria-haspopup="dialog"
            className={badge+" nodrag nopan text-cyan hover:bg-cyan/10 focus-visible:outline"}
            title="Break library link to edit this copy" aria-label={"Break library link for "+name}
            onDoubleClick={event=>event.stopPropagation()}
            onClick={event=>{event.stopPropagation(); dialog.current?.showModal()}}>
            <Link2 size={16} aria-hidden="true" />
        </button>
        <dialog ref={dialog} aria-label="Break library link" onClick={event=>event.stopPropagation()}
            onDoubleClick={event=>event.stopPropagation()} onKeyDown={event=>event.stopPropagation()}
            className="nodrag nopan m-auto w-96 max-w-[90vw] rounded border border-border bg-[var(--surface)] p-5 text-left text-sm text-[var(--text)] shadow-xl backdrop:bg-black/50">
            <strong className="break-words">Break library link for {name}?</strong>
            <p className="my-3 whitespace-normal">You can edit the blocks inside this copy. The library and other copies stay unchanged.</p>
            <div className="flex justify-end gap-2">
                <button type="button" className="rounded border border-border px-3 py-1" onClick={()=>dialog.current?.close()}>Cancel</button>
                <button type="button" className="rounded bg-cyan/10 px-3 py-1 text-cyan" onClick={()=>{dialog.current?.close(); onDetach()}}>Break library link</button>
            </div>
        </dialog>
    </>;
}
