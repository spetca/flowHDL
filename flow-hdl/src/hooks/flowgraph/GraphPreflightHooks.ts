import {useEffect} from "react";
import {emitter} from "../../events/Emitter.ts";
import {API_BASE} from "../../lib/ApiBase.ts";
import {apiDiagnostics} from "../../lib/ApiDiagnostics.ts";

const PREFLIGHT_DELAY_MS = 650;

/** Debounced validation by the compiler front end; never generates or simulates hardware. */
export function useGraphPreflight(snapshot: string, hasNodes: boolean) {
    useEffect(() => {
        if (!hasNodes) {
            emitter.emit("compiler_diagnostics", []);
            return;
        }

        const controller = new AbortController();
        const timer = window.setTimeout(async () => {
            try {
                const response = await fetch(`${API_BASE}/api/validate/`, {
                    method: "POST",
                    headers: {"Content-Type": "application/json"},
                    body: JSON.stringify({module: JSON.parse(snapshot)}),
                    signal: controller.signal,
                });
                const result = await response.json();
                if (controller.signal.aborted) return;
                const diagnostics = apiDiagnostics(result);
                if (response.ok && result.success) {
                    emitter.emit("compiler_diagnostics", []);
                } else if (diagnostics.length > 0) {
                    emitter.emit("compiler_diagnostics", diagnostics);
                }
            } catch (error) {
                if (!controller.signal.aborted) {
                    // Connection state owns backend availability. Preflight is intentionally quiet.
                    console.debug("Graph preflight unavailable", error);
                }
            }
        }, PREFLIGHT_DELAY_MS);

        return () => {
            window.clearTimeout(timer);
            controller.abort();
        };
    }, [snapshot, hasNodes]);
}
