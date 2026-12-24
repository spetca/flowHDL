import {useState} from "react";
import type {TParam} from "../../types/TBlockProps.ts";
import {parameterNameError, type ParameterValue} from "../../lib/SubsystemParameters.ts";

const KINDS: Record<string, ParameterValue> = {Number: 1, Text: "", "On/off": false};

const field = "rounded border border-border bg-[var(--surface)] px-2 py-1 font-mono text-xs text-[var(--text)]";

/** Text that becomes a value when the field is left, so that no unfinished number reaches the design. */
const ValueInput = ({param, disabled, onChange}: {param: TParam; disabled: boolean; onChange: (value: ParameterValue) => void}) => {
    const [draft, setDraft] = useState<string | null>(null);
    const label = `Value of ${param.id}`;
    if (typeof param.value === "boolean")
        return <input type="checkbox" aria-label={label} disabled={disabled} checked={param.value} onChange={event => onChange(event.target.checked)}/>;
    const commit = () => {
        if (draft === null) return;
        const value = typeof param.value === "number" ? (/^\s*[+-]?\d+\s*$/.test(draft) ? Number(draft) : NaN) : draft;
        if ((typeof value === "string" || Number.isSafeInteger(value)) && value !== param.value) onChange(value);
        setDraft(null);
    };
    return <input aria-label={label} disabled={disabled} className={`${field} w-28`} value={draft ?? String(param.value)} spellCheck={false}
        onChange={event => setDraft(event.target.value)} onBlur={commit}
        onKeyDown={event => { if (event.key === "Enter") event.currentTarget.blur(); if (event.key === "Escape") setDraft(null); }}/>;
};

/** Declare the parameters of the subsystem on the canvas. Each instance gets its own values in the graph around it. */
export function LevelParameters({params, change, readOnly, inside}: {
    params: TParam[]; change: (params: TParam[], released?: string) => void; readOnly: boolean; inside: boolean;
}) {
    const [open, setOpen] = useState(false);
    const [name, setName] = useState("");
    const [kind, setKind] = useState("Number");
    const error = name ? parameterNameError(name, params) : null;
    const add = () => {
        if (!name || error) return;
        change([...params, {id: name, name, description: "", value: KINDS[kind]} as TParam]);
        setName("");
    };
    const title = inside ? "Subsystem parameters" : "Design parameters";
    return <div className="relative" onKeyDown={event => event.stopPropagation()} onKeyUp={event => event.stopPropagation()}>
        <button aria-expanded={open} onClick={() => setOpen(!open)} className="rounded border border-border px-2 py-1 text-xs text-[var(--text)] hover:text-cyan">
            {title}{params.length ? ` (${params.length})` : ""}</button>
        {open && <div role="dialog" aria-label={title} className="absolute left-0 top-full z-30 mt-1 w-96 rounded border border-border bg-[var(--surface)] p-3 text-xs text-[var(--text)] shadow-xl">
            <p className="mb-2 text-[var(--muted)]">{inside
                ? "Blocks in this subsystem can use these values. Each instance of the subsystem has its own."
                : "Top-level blocks can use these values. They become subsystem parameters when another design adds this one as a module."}</p>
            {params.map(param => <div key={param.id} className="mb-1 flex items-center gap-2">
                <span className="flex-1 truncate font-mono" title={param.id}>{param.id}</span>
                {param.parameter ? <span className="font-mono text-cyan">= {param.parameter} ({String(param.value)})</span>
                    : <ValueInput param={param} disabled={readOnly}
                        onChange={value => change(params.map(item => item === param ? {...param, value} as TParam : item))}/>}
                {!readOnly && <button aria-label={`Remove ${param.id}`} title="Blocks that use it keep its last value"
                    onClick={() => change(params.filter(item => item !== param), param.id)}>×</button>}
            </div>)}
            {!readOnly && <form className="mt-2 flex items-center gap-2" onSubmit={event => { event.preventDefault(); add(); }}>
                <input aria-label="New parameter name" placeholder="NAME" className={`${field} min-w-0 flex-1`} value={name} spellCheck={false}
                    onChange={event => setName(event.target.value)}/>
                <select aria-label="Kind of value" className={field} value={kind} onChange={event => setKind(event.target.value)}>
                    {Object.keys(KINDS).map(item => <option key={item}>{item}</option>)}</select>
                <button disabled={!name || !!error} className="rounded border border-border px-2 py-1 disabled:opacity-50">Add</button>
            </form>}
            {error && <p role="alert" className="mt-1 text-[var(--danger)]">{error}</p>}
        </div>}
    </div>;
}
