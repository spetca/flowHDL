import {useCallback, useEffect, useLayoutEffect, useRef, useState} from "react";
import {digest} from "../../lib/RtlTrace.ts";
import {emitter} from "../../events/Emitter.ts";
import type {TCenterTab} from "../../types/TCenterTab.ts";

export type ProjectSnapshot = {revision: string; serialize: () => string};

type Props = {
    path: string | null;
    fileDigest?: string;
    snapshot: ProjectSnapshot;
    tabs: TCenterTab[];
    savingCopy: React.MutableRefObject<boolean>;
};

export function useProjectPersistence(props: Props) {
    // A write captures the path and complete document together. Acknowledging one
    // revision never marks a newer edit saved, even during undo or a project switch.
    const latest = useRef(props);
    useLayoutEffect(() => { latest.current = props; });
    const saved = useRef({revision: props.snapshot.revision, digest: props.fileDigest});
    const pending = useRef<Promise<boolean> | null>(null);
    const [change, setChange] = useState<{digest: string | null} | null>(null);
    const observed = useRef<string | null | undefined>(undefined);
    const updateChange = useCallback((value?: string | null) => {
        if (value === observed.current) return;
        observed.current = value;
        setChange(value === undefined ? null : {digest: value});
    }, []);
    const markSaved = useCallback((snapshot: ProjectSnapshot, fileDigest?: string) => {
        saved.current = {revision: snapshot.revision, digest: fileDigest};
        updateChange();
    }, [updateChange]);

    useEffect(() => {
        const path = props.path;
        const api = window.electronAPI;
        if (!path || !api) return;
        let stopped = false, checking = false;
        const check = async () => {
            if (checking || pending.current) return;
            const base = saved.current;
            checking = true;
            try {
                const current = await api.projectDigest(path);
                if (stopped || pending.current || saved.current !== base) return;
                updateChange(current === base.digest ? undefined : current);
            } catch {
                // A disconnected volume may become available again. Saves still check the original file.
            } finally { checking = false; }
        };
        void check();
        const timer = setInterval(check, 1000);
        window.addEventListener("focus", check);
        return () => {
            stopped = true;
            clearInterval(timer);
            window.removeEventListener("focus", check);
        };
    }, [props.path, updateChange]);

    const flush = useCallback(async (force = false, override?: {digest: string | null}): Promise<boolean> => {
        for (;;) {
            if (pending.current) {
                if (!await pending.current) return false;
                force = false;
                continue;
            }
            const {path, snapshot} = latest.current;
            const base = saved.current;
            if (!path || (!force && base.revision === snapshot.revision)) return true;
            const expected = override ? override.digest : base.digest;
            override = undefined;
            if (expected === undefined) return false;
            const write = async () => {
                try {
                    const content = snapshot.serialize();
                    const fileDigest = await digest(content);
                    await window.electronAPI!.writeFile(path, content, expected);
                    markSaved(snapshot, fileDigest);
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
        if (!props.path || change || saved.current.revision === props.snapshot.revision) return;
        const timer = setTimeout(() => { void flush(); }, 1500);
        return () => clearTimeout(timer);
    }, [props.path, props.snapshot.revision, change, flush]);

    const keepMine = async () => {
        if (!change || pending.current) return;
        const message = change.digest === null ? "Recreate the missing .flow file from the open project?"
            : "Replace the .flow file on disk with the open project? This discards the external edits.";
        if (await window.electronAPI!.confirm(message)) await flush(true, change);
    };

    const prepareLeave = useCallback(async (reload = false) => {
        const {path, snapshot, tabs, savingCopy} = latest.current;
        if (savingCopy.current || (reload && pending.current)) return false;
        const dirtyTabs = tabs.filter(tab => tab.kind === "hdl" && tab.dirty);
        const unsaved = (!path || reload) && snapshot.revision !== saved.current.revision;
        if (dirtyTabs.length || unsaved) {
            const items = [...(unsaved ? ["this unsaved project"] : []), ...dirtyTabs.map(tab => tab.label)];
            const message = "Discard unsaved changes to " + items.join(", ") + "? Cancel to return and save.";
            const accepted = window.electronAPI ? await window.electronAPI.confirm(message) : window.confirm(message);
            if (!accepted) return false;
        }
        if (!reload && path && !await flush()) return false;
        // Keep editing when the user made new unsaved changes while a dialog or write was pending.
        const now = latest.current;
        return !savingCopy.current && now.path === path &&
            (path && !reload ? now.snapshot.revision === saved.current.revision : now.snapshot.revision === snapshot.revision) &&
            now.tabs.every(tab => tab.kind !== "hdl" || !tab.dirty || dirtyTabs.includes(tab));
    }, [flush]);

    useEffect(() => {
        const closing = (event: BeforeUnloadEvent) => {
            const {snapshot, tabs, savingCopy} = latest.current;
            if (!pending.current && !savingCopy.current && saved.current.revision === snapshot.revision &&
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

    return {flush, markSaved, prepareLeave, prepareReload: () => prepareLeave(true), change, keepMine};
}
