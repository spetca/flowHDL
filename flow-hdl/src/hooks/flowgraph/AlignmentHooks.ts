import {useEffect, useState} from "react";
import {API_BASE} from "../../lib/ApiBase.ts";
import {alignedBlocks, type AlignedBlock} from "../../lib/Alignment.ts";

const ANALYSIS_DELAY_MS = 400;

/** Alignment of the whole design, or undefined while it is analyzed or does not validate. */
export function useAlignment(request: string, enabled: boolean): AlignedBlock[] | undefined {
    const [result, setResult] = useState<{request: string; blocks: AlignedBlock[]}>();
    useEffect(() => {
        if (!enabled) return;
        const controller = new AbortController();
        const timer = window.setTimeout(async () => {
            try {
                const response = await fetch(`${API_BASE}/api/alignment/`, {
                    method: "POST", headers: {"Content-Type": "application/json"}, body: request, signal: controller.signal,
                });
                const answer = await response.json();
                if (!controller.signal.aborted && response.ok && answer.success) setResult({request, blocks: alignedBlocks(answer)});
            } catch (error) {
                if (!controller.signal.aborted) console.debug("Alignment analysis unavailable", error);
            }
        }, ANALYSIS_DELAY_MS);
        return () => {
            window.clearTimeout(timer);
            controller.abort();
        };
    }, [request, enabled]);
    // Never show the findings of an earlier design.
    return enabled && result?.request === request ? result.blocks : undefined;
}
