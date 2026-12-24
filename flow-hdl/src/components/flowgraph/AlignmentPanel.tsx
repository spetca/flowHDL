import type {AlignedBlock, AlignmentState} from "../../lib/Alignment.ts";

const TITLES: Record<AlignmentState, string> = {offset: "Offset", unknown: "Unknown", intentional: "Intentional", aligned: "Aligned"};

type Props = {
    pending: boolean;
    blocks: AlignedBlock[];
    names: Map<string, string>;
    readOnly: boolean;
    onAccept: (blocks: AlignedBlock[], accept: boolean) => void;
    onFocus: (nodeId: string) => void;
};

/** Advice on where a block combines signals of different age. Nothing here changes the hardware. */
export const AlignmentPanel = ({pending, blocks, names, readOnly, onAccept, onFocus}: Props) => {
    const offsets = blocks.filter(item => item.state === "offset");
    const button = "shrink-0 rounded border border-border px-2 py-0.5 hover:text-cyan focus-visible:outline";
    return (
        <section aria-label="Pipeline alignment" className="m-2 w-[min(420px,40vw)] rounded border border-border bg-[var(--surface)] p-2 text-xs text-[var(--text)] shadow-xl">
            <div className="flex items-center justify-between gap-2">
                <strong>Pipeline alignment</strong>
                {!readOnly && offsets.length > 1 && <button className={button} onClick={() => onAccept(offsets, true)}>
                    Mark all {offsets.length} as intentional
                </button>}
            </div>
            {pending ? <p className="mt-1 text-[var(--muted)]">Waiting for a design that validates…</p>
                : <p className="mt-1 text-[var(--muted)]">{(Object.keys(TITLES) as AlignmentState[]).map(state =>
                    `${blocks.filter(item => item.state === state).length} ${TITLES[state].toLowerCase()}`).join(" · ")}</p>}
            <ul className="mt-1 max-h-48 overflow-y-auto">
                {(Object.keys(TITLES) as AlignmentState[]).filter(state => state !== "aligned").flatMap(state =>
                    blocks.filter(item => item.state === state).map(item => (
                        <li key={item.nodeId} className="flex items-start gap-2 border-t border-border py-1">
                            <button className="min-w-0 flex-1 text-left hover:text-cyan" onClick={() => onFocus(item.nodeId)}>
                                <span className="font-semibold">{TITLES[state]} · {names.get(item.nodeId) ?? item.nodeId}</span>
                                <span className="block text-[var(--muted)]">{item.message}</span>
                            </button>
                            {!readOnly && state !== "unknown" && <button className={button} onClick={() => onAccept([item], state === "offset")}>
                                {state === "offset" ? "Intentional" : "Undo"}
                            </button>}
                        </li>)))}
            </ul>
        </section>
    );
};
