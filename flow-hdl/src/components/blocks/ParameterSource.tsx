import {useState} from "react";
import type {TParam} from "../../types/TBlockProps.ts";
import {type ParameterValue, unbound, usable} from "../../lib/SubsystemParameters.ts";

const field = "rounded border border-border bg-[var(--surface)] px-2 py-1 font-mono text-xs text-[var(--text)]";

/** Choose between a value of the block itself and a parameter of the subsystem around it. */
export const ParameterSource = ({param, scope, setParam, disabled}: {
    param: TParam; scope: TParam[]; setParam: (param: TParam) => void; disabled?: boolean;
}) => {
    const choices = usable(param, scope);
    if (!choices.length && !param.parameter) return null;
    const missing = param.parameter && !choices.some(item => item.id === param.parameter);
    return <label className="flex items-center gap-2 text-[9px] text-gray-500">
        <span className="flex-1">Value from</span>
        <select aria-label={`Source of ${param.name || param.id}`} value={param.parameter ?? ""} disabled={disabled}
            className="max-w-36 rounded border border-[var(--border)] bg-[var(--surface)] px-1 py-0.5 font-mono text-[9px] text-gray-200"
            onChange={event => {
                const source = scope.find(item => item.id === event.target.value);
                setParam(source ? {...param, parameter: source.id, value: source.value} as TParam : unbound(param));
            }}>
            <option value="">this block</option>
            {missing && <option value={param.parameter}>{param.parameter} (missing)</option>}
            {choices.map(item => <option key={item.id} value={item.id}>{item.id}</option>)}
        </select>
    </label>;
};

/** The value of a subsystem parameter. Text becomes a value when the field is left, so no unfinished number reaches the design. */
export const ParameterValueInput = ({param, disabled, onChange}: {param: TParam; disabled: boolean; onChange: (value: ParameterValue) => void}) => {
    const [draft, setDraft] = useState<string | null>(null);
    const label = `Value of ${param.id}`;
    if (param.parameter) return <span className="font-mono text-cyan">= {param.parameter} ({String(param.value)})</span>;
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
