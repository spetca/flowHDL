import {Link2, Unlink, Box} from "lucide-react";
import type {LibraryLink} from "../../../lib/LibrarySubsystem.ts";

export function LibraryBadge({link}: {link?: LibraryLink}) {
    const state = link?.state ?? "local";
    const label = state === "linked" ? "Library linked — select this block, then Break library link in the graph toolbar to customize"
        : state === "detached" ? "Library link broken — this instance is locally editable" : "Local subsystem — editable";
    const Icon = state === "linked" ? Link2 : state === "detached" ? Unlink : Box;
    return <span data-library-state={state} title={label} role="img" aria-label={label}
        className="absolute left-1 top-1 z-10 rounded bg-[var(--surface)] p-0.5 text-[var(--text)]">
        <Icon size={13} aria-hidden="true" />
    </span>;
}
