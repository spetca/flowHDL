import {useCallback, useEffect, useLayoutEffect, useRef} from "react";
import {emitter} from "../../events/Emitter.ts";
import type {TCenterTab} from "../../types/TCenterTab.ts";

export type ProjectSnapshot = {revision: string; serialize: () => string};

type Props = {
    path: string | null;
    snapshot: ProjectSnapshot;
    tabs: TCenterTab[];
    savingCopy: React.MutableRefObject<boolean>;
};

export function useProjectPersistence(props: Props) {
    // A write captures the path and complete document together. Acknowledging one
    // revision never marks a newer edit saved, even during undo or a project switch.
    const latest = useRef(props);
    useLayoutEffect(() => { latest.current = props; });
    const saved = useRef(props.snapshot.revision);
    const pending = useRef<Promise<boolean> | null>(null);
    const markSaved = useCallback((snapshot: ProjectSnapshot) => { saved.current = snapshot.revision; }, []);
    const flush = useCallback(async (force = false): Promise<boolean> => {
        for (;;) {
            if (pending.current) {
                if (!await pending.current) return false;
                force = false;
                continue;
            }
            const {path, snapshot} = latest.current;
            if (!path || (!force && saved.current === snapshot.revision)) return true;
            const write = async () => {
                try {
                    await window.electronAPI!.writeFile(path, snapshot.serialize());
                    markSaved(snapshot);
                    return true;
                } catch (error) {
                    emitter.emit("toast", {type: "error", message: "Could not save project. " + String(error)});
                    return false;
                }
            };
            pending.current = write().finally(() => { pending.current = null; });
            if (!await pending.current) return false;
            force = false;
        }
    }, [markSaved]);

    useEffect(() => {
        if (!props.path || saved.current === props.snapshot.revision) return;
        const timer = setTimeout(() => { void flush(); }, 1500);
        return () => clearTimeout(timer);
    }, [props.path, props.snapshot.revision, flush]);

    const prepareLeave = useCallback(async () => {
        const {path, snapshot, tabs, savingCopy} = latest.current;
        if (savingCopy.current) return false;
        const dirtyTabs = tabs.filter(tab => tab.kind === "hdl" && tab.dirty);
        const unsaved = !path && snapshot.revision !== saved.current;
        if (dirtyTabs.length || unsaved) {
            const items = [...(unsaved ? ["this unsaved project"] : []), ...dirtyTabs.map(tab => tab.label)];
            const message = "Discard unsaved changes to " + items.join(", ") + "? Cancel to return and save.";
            const accepted = window.electronAPI ? await window.electronAPI.confirm(message) : window.confirm(message);
            if (!accepted) return false;
        }
        if (path && !await flush()) return false;
        // Keep editing when the user made new unsaved changes while a dialog or write was pending.
        const now = latest.current;
        return !savingCopy.current && now.path === path &&
            (path ? now.snapshot.revision === saved.current : now.snapshot.revision === snapshot.revision) &&
            now.tabs.every(tab => tab.kind !== "hdl" || !tab.dirty || dirtyTabs.includes(tab));
    }, [flush]);

    useEffect(() => {
        const closing = (event: BeforeUnloadEvent) => {
            const {snapshot, tabs, savingCopy} = latest.current;
            if (!pending.current && !savingCopy.current && saved.current === snapshot.revision &&
                !tabs.some(tab => tab.kind === "hdl" && tab.dirty)) return;
            event.preventDefault();
            event.returnValue = true;
        };
        const unsubscribe = window.electronAPI?.onBeforeClose(prepareLeave);
        window.addEventListener("beforeunload", closing);
        return () => {
            unsubscribe?.();
            window.removeEventListener("beforeunload", closing);
        };
    }, [prepareLeave]);

    return {flush, markSaved, prepareLeave};
}
