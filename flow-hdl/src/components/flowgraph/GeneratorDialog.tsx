import {placeGeneratedGraph} from '../../lib/GeneratedLayout.ts'
import {useEffect, useRef, useState} from "react";
import type {TModuleConfig, TModuleGraph} from "../../types/TModuleConfig.ts";
import {API_BASE} from "../../lib/ApiBase.ts";
import {formatApiError} from "../../lib/ApiDiagnostics.ts";
import {isCounterGenerator, prepareLibraryReplacement, type LibraryReplacement} from "../../lib/LibraryRegeneration.ts";

type Spec = {type: string; default?: unknown; minimum?: number; maximum?: number; allowed?: string[]};
type CatalogEntry = {id: string; version: string; parameters: Record<string, Spec>; constraints: string[]};

export default function GeneratorDialog({nodeId, graph, onApply, onClose}: {
    nodeId: string; graph: TModuleGraph;
    onApply: (candidate: LibraryReplacement) => Promise<void>; onClose: () => void;
}) {
    const node = graph.nodes.find(item => item.id === nodeId)!;
    const generator = node.data.libraryLink!.generator!;
    const counter = isCounterGenerator(generator.id);
    const [catalog, setCatalog] = useState<CatalogEntry>();
    const [fields, setFields] = useState<Record<string, string>>(() => Object.fromEntries(
        Object.entries(generator.parameters).map(([key, value]) => [key, typeof value === 'string' ? value : JSON.stringify(value)])));
    const [candidate, setCandidate] = useState<LibraryReplacement>();
    const [summary, setSummary] = useState<Record<string, unknown>>();
    const [error, setError] = useState("");
    const [busy, setBusy] = useState(false);
    const closeButton = useRef<HTMLButtonElement>(null);
    useEffect(() => {
        closeButton.current?.focus();
        const controller = new AbortController();
        fetch(`${API_BASE}/api/library-generators/`, {signal: controller.signal}).then(async response => {
            const result = await response.json();
            if (!response.ok) throw new Error(formatApiError(result, response.status));
            const entry = (result.generators as CatalogEntry[]).find(item => item.id === generator.id && item.version === generator.version);
            if (!entry) throw new Error("Pinned generator version is unavailable. The saved graph remains usable.");
            if (!controller.signal.aborted) setCatalog(entry);
        }).catch(reason => {if (!controller.signal.aborted) setError(String(reason));});
        return () => controller.abort();
    }, [generator.id, generator.version]);

    const preview = async () => {
        setBusy(true); setError(""); setCandidate(undefined); setSummary(undefined);
        try {
            const parameters = Object.fromEntries(Object.entries(fields).map(([key, value]) => [key,
                ['string','enum'].includes(catalog?.parameters[key]?.type ?? '') ? value : JSON.parse(value)]));
            const response = await fetch(`${API_BASE}/api/library-generators/expand`, {
                method: "POST", headers: {"Content-Type": "application/json"},
                body: JSON.stringify({generatorId: generator.id, generatorVersion: generator.version, parameters}),
            });
            const result = await response.json();
            if (!response.ok || !result.success) throw new Error(formatApiError(result, response.status));
            placeGeneratedGraph(result.module.graph)
            setCandidate(prepareLibraryReplacement(graph, nodeId, result.module as TModuleConfig));
            setSummary(result.summary);
        } catch (reason) {setError(reason instanceof Error ? reason.message : String(reason));}
        finally {setBusy(false);}
    };
    const apply = async () => {
        if (!candidate) return;
        setBusy(true); setError("");
        try {await onApply(candidate); onClose();}
        catch (reason) {setError(reason instanceof Error ? reason.message : String(reason)); setCandidate(undefined);}
        finally {setBusy(false);}
    };
    return <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/40" onKeyDown={event => {
        event.stopPropagation();
        if (event.key === "Escape" && !busy) onClose();
        if (event.key === "Tab") {
            const items = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), select:not(:disabled)'));
            const first = items[0], last = items.at(-1);
            if (event.shiftKey && document.activeElement === first) {event.preventDefault(); last?.focus();}
            if (!event.shiftKey && document.activeElement === last) {event.preventDefault(); first?.focus();}
        }
    }}>
        <section role="dialog" aria-modal="true" aria-label="Configure generated subsystem" className="max-h-[85vh] w-[520px] max-w-[95vw] overflow-auto rounded border border-border bg-[var(--surface)] p-5 text-sm text-[var(--text)] shadow-xl">
            <h2 className="text-base font-semibold">Configure {node.data.name}</h2>
            <p className="my-2 text-xs">{generator.id} · pinned {generator.version}</p>
            <p className="my-2 text-xs">{counter ? 'Width sets the number of bits on count. Reset clears the register even when enable is low.' : 'Preview leaves the graph unchanged. Apply validates the whole design and clears simulation results. Interface-changing edits are not supported yet.'}</p>
            {catalog && <fieldset disabled={busy} className="space-y-3">
                {Object.entries(catalog.parameters).map(([key, spec]) => <label key={key} className="flex items-center justify-between gap-3">
                    <span>{key}{spec.minimum !== undefined ? ` (${spec.minimum}–${spec.maximum})` : ""}</span>
                    {spec.type === "boolean" ? <select aria-label={`Generator ${key}`} value={fields[key] ?? String(spec.default)} onChange={event => {setFields({...fields, [key]:event.target.value}); setCandidate(undefined); setSummary(undefined);}} className="rounded border border-border bg-[var(--surface)] p-1">
                        <option value="false">false</option><option value="true">true</option>
                    </select> : spec.type === 'enum' ? <select aria-label={`Generator ${key}`} value={fields[key] ?? String(spec.default)} onChange={event => {setFields({...fields,[key]:event.target.value});setCandidate(undefined);setSummary(undefined);}} className="rounded border border-border bg-[var(--surface)] p-1">
                        {spec.allowed?.map(value => <option key={value} value={value}>{value}</option>)}
                    </select> : <input aria-label={`Generator ${key}`} value={fields[key] ?? ""} onChange={event => {setFields({...fields, [key]:event.target.value}); setCandidate(undefined); setSummary(undefined);}}
                        className="w-48 rounded border border-border bg-[var(--surface)] p-1 font-mono" />}
                </label>)}
                <p className="text-xs">{catalog.constraints.join(". ")}.{!counter && ' Stage lists use JSON, for example [1, 2].'}</p>
            </fieldset>}
            {summary && <div role="status" className="my-3 rounded border border-border p-3">
                {typeof (summary.latency ?? summary.latencyToFirstOutput) === 'number' &&
                    <p>{generator.id === 'flow.nco' ? 'Tuning to output' : 'Data delay'} {String(summary.latency ?? summary.latencyToFirstOutput)} {['flow.lms', 'flow.fft'].includes(generator.id) ? 'enabled clocks' : 'clocks'}</p>}
                {typeof summary.phaseToOutputLatency === 'number' &&
                    <p>Phase to output {summary.phaseToOutputLatency} clocks</p>}
                {typeof summary.gradientDelay === 'number' && summary.gradientDelay > 0 &&
                    <p>Weight updates use gradients from {summary.gradientDelay} enabled clocks earlier. Check convergence and reduce the step size if needed.</p>}
                {typeof summary.initiationInterval === 'number' && <p>Initiation interval {summary.initiationInterval} clk</p>}
                {counter ? <p>Count width {String(summary.outputWidth)} bits · Terminal count {String(summary.terminalCount)}</p>
                    : <p>External ports and wiring unchanged.</p>}
                {generator.id === 'flow.fir' && <pre className="mt-2 overflow-auto text-xs">{JSON.stringify(summary,null,2)}</pre>}
                <pre className="mt-2 overflow-auto text-xs">{JSON.stringify({before: candidate?.oldParameters, after: candidate?.newParameters}, null, 2)}</pre>
            </div>}
            {error && <p role="alert" className="my-3 text-red-400">{error}</p>}
            <div className="mt-4 flex justify-end gap-3">
                <button ref={closeButton} disabled={busy} onClick={onClose} className="rounded border border-border px-3 py-2">Cancel</button>
                <button disabled={busy || !catalog} onClick={preview} className="rounded border border-border px-3 py-2 disabled:opacity-40">Preview</button>
                <button disabled={busy || !candidate} onClick={apply} className="rounded border border-border px-3 py-2 disabled:opacity-40">Apply</button>
            </div>
        </section>
    </div>;
}
