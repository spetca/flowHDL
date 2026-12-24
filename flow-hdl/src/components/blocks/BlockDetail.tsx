import React, { Fragment, useEffect, useRef, useState } from "react";
import { NodeToolbar, Position } from "reactflow";
import {useLevelParameters} from "../../context/LevelParametersContext.ts";
import {unbound, usable} from "../../lib/SubsystemParameters.ts";
import {useGraphReadOnly} from "../../context/GraphReadOnlyContext.ts";
import type { TDataType, IPort, PortFormat } from "../../interfaces/IPort.ts";
import { formatPortType } from "../../lib/PortType.ts";
import type { TParam } from "../../types/TBlockProps.ts";
import {portFormat, withFormat} from "../../lib/SignalType.ts";
import {portDisplayName} from "../../lib/BlockPresentation.ts";
import {isRAM, ramDepth, ramDepthParameter, ramInputRole} from '../../lib/MemoryConfiguration.ts';
import {firCoefficientError, parseIntegerParameter} from "../../lib/ParameterEditing.ts";
import {
    contractSignalDescription,
    describeTiming,
    getBlockContract,
    type ParameterContract,
} from "../../lib/BlockContracts.ts";

const VERILOG_ID = /^[a-zA-Z_][a-zA-Z0-9_]*$/;
const sanitizeVerilogId = (v: string) => v.replace(/[^a-zA-Z0-9_]/g, "");

// ── Fixed-point type parser/formatter ───────────────────────────────────────

function parseFixdt(raw: string): Partial<PortFormat> | null {
    let s = raw.trim().toLowerCase();

    // complex prefix: cfixdt(...) or "complex fixdt(...)" or cint16 etc.
    let isComplex = false;
    if (s.startsWith("complex ")) { isComplex = true; s = s.slice(8).trim(); }
    else if (s.startsWith("cfixdt(")) { isComplex = true; s = s.slice(1); }
    else if (s.startsWith("cint") || s.startsWith("cuint")) { isComplex = true; s = s.slice(1); }

    // fixdt(signed, wordLen) or fixdt(signed, wordLen, fracLen)
    const fixM = s.match(/^fixdt\s*\(\s*([01])\s*,\s*(\d+)(?:\s*,\s*(-?\d+))?\s*\)$/);
    if (fixM) {
        const signed = fixM[1] === "1";
        const widthValue = parseInt(fixM[2]);
        const fractionBits = fixM[3] !== undefined ? parseInt(fixM[3]) : 0;
        const dataType: TDataType = isComplex ? "complex" : fractionBits !== 0 ? "fixed" : "int";
        return { signed, widthValue, fractionBits, dataType };
    }

    // int8 / uint16 / int32 etc.
    const intM = s.match(/^(u?)int(\d+)$/);
    if (intM) {
        return { signed: intM[1] !== "u", widthValue: parseInt(intM[2]), fractionBits: 0, dataType: isComplex ? "complex" : "int" };
    }

    // single / float32 / double / float64 / float16
    if (s === "single" || s === "float32") return { signed: true, widthValue: 32, fractionBits: 0, dataType: "float" };
    if (s === "double" || s === "float64") return { signed: true, widthValue: 64, fractionBits: 0, dataType: "float" };
    if (s === "float16") return { signed: true, widthValue: 16, fractionBits: 0, dataType: "float" };

    return null;
}

function toFixdt({dataType, widthValue, signed, fractionBits}: PortFormat): string {
    const s = signed ? 1 : 0;
    if (dataType === "float") {
        if (widthValue === 16) return "float16";
        return widthValue === 64 ? "double" : "single";
    }
    const prefix = dataType === "complex" ? "c" : "";
    if (fractionBits !== 0 || dataType === "fixed") return `${prefix}fixdt(${s},${widthValue},${fractionBits})`;
    return `${prefix}fixdt(${s},${widthValue})`;
}

// Uncontrolled input — only syncs from props when not focused
const NumInput = ({ value, min = 1, max = 512, onChange }: {
    value: number; min?: number; max?: number; onChange: (v: number) => void
}) => {
    const ref = useRef<HTMLInputElement>(null);

    useEffect(() => {
        if (ref.current && document.activeElement !== ref.current) {
            ref.current.value = String(value);
        }
    }, [value]);

    const commit = () => {
        if (!ref.current) return;
        const n = parseIntegerParameter(ref.current.value, min, max);
        if (n !== null) {
            ref.current.value = String(n);
            onChange(n);
        } else {
            ref.current.value = String(value);
        }
    };

    return (
        <input
            ref={ref}
            type="text"
            inputMode="numeric"
            defaultValue={String(value)}
            onBlur={commit}
            onKeyDown={e => {
                if (e.key === "Enter") (e.target as HTMLInputElement).blur();
                if (e.key === "Escape" && ref.current) { ref.current.value = String(value); ref.current.blur(); }
            }}
            className="w-16 text-[9px] font-mono border border-[var(--border)] rounded px-2 py-1 bg-[var(--surface)] text-gray-200 focus:border-cyan/50 focus:outline-none text-center"
            spellCheck={false}
        />
    );
};

type Props = {
    blockTypeId: string
    description?: string
    name: string
    setName: (val: string) => void
    inputPorts: IPort[]
    setInputPort: (port: IPort) => void
    outputPorts: IPort[]
    setOutputPort: (port: IPort) => void
    params: TParam[]
    setParam: (param: TParam) => void
    isOpen: boolean
    onClose: () => void
}

const FIXDT_SYNTAX = [
    ["fixdt(1,16)", "signed 16-bit int"],
    ["fixdt(0,16)", "unsigned 16-bit int"],
    ["fixdt(1,16,15)", "s16 Q1.15 (≈ ±1.0)"],
    ["fixdt(0,18,12)", "u18, 12 frac bits"],
    ["int16 / uint8", "shorthand integers"],
    ["single / double", "float32 / float64"],
    ["cfixdt(1,16,15)", "complex Q1.15 (I/Q)"],
    ["cint16", "complex int16"],
] as const;

const SectionLabel = ({ children }: { children: React.ReactNode }) => (
    <div className="px-3 pt-3 pb-1 text-[8px] font-bold uppercase tracking-[0.2em] text-gray-600">
        {children}
    </div>
);

/** The editable text of a port's type. It shows every new type, and leaving it unchanged edits nothing. */
const useTypeText = (port: IPort, setPort: (p: IPort) => void) => {
    const current = toFixdt(portFormat(port));
    const [raw, setRaw] = useState(current);
    const [error, setError] = useState(false);
    useEffect(() => { setRaw(current); setError(false); }, [current]);

    const commit = (text: string) => {
        if (text === current) return setError(false);
        const parsed = parseFixdt(text);
        try {
            const next = parsed && withFormat(port, parsed);
            setError(!next);
            if (!next) return;
            setPort(next);
            setRaw(toFixdt(portFormat(next)));
        } catch {
            setError(true); // Such as zero bits.
        }
    };
    return {raw, setRaw, error, setError, commit};
};

// Simplified fixdt-style input used for inPort / outPort blocks
const PortTypeInput = ({ port, setPort }: { port: IPort; setPort: (p: IPort) => void }) => {
    const {raw, setRaw, error, setError, commit} = useTypeText(port, setPort);
    const typeStr = formatPortType(portFormat(port)), {parallelization} = portFormat(port);

    return (
        <div className="px-3 py-3">
            <div className="flex items-center justify-between mb-2">
                <span className="text-[9px] font-mono text-gray-600">Data type</span>
                <span className="text-[9px] font-mono text-amber-400 font-bold bg-amber-900/20 border border-amber-700/30 px-1.5 py-0.5 rounded-sm">{typeStr}</span>
            </div>
            <input
                value={raw}
                onChange={e => { setRaw(e.target.value); setError(false); }}
                onBlur={e => commit(e.target.value)}
                onKeyDown={e => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }}
                placeholder="fixdt(1,16,0)"
                className={`w-full text-[10px] font-mono border rounded px-2 py-1.5 bg-[var(--surface)] focus:outline-none transition-colors ${
                    error ? "border-red-500/50 text-red-400 focus:border-red-500/70" : "border-[var(--border)] text-gray-200 focus:border-cyan/50"
                }`}
                spellCheck={false}
            />
            {error
                ? <p className="text-[8px] text-red-400 mt-1 font-mono">e.g. fixdt(1,16,15) · int16 · single</p>
                : <p className="text-[8px] text-gray-700 mt-1 font-mono">fixdt(signed,bits,frac) · int16 · cint16</p>
            }
            {/* Parallelization — kept separate, rarely needed */}
            <div className="flex items-center gap-2 mt-2.5 pt-2.5 border-t border-[var(--border)]">
                <span className="text-[9px] font-mono text-gray-600 flex-1">Parallelization</span>
                <NumInput value={parallelization} min={1} max={32} onChange={n => setPort(withFormat(port, {parallelization: n}))} />
                {parallelization > 1 && <span className="text-[8px] text-gray-600 font-mono">×{parallelization}</span>}
            </div>
        </div>
    );
};

// All port rows now use fixdt-style input — consistent with inPort/outPort
const PortRow = ({ port, setPort, label, typeSource }: { port: IPort; setPort: (p: IPort) => void; label: string; typeSource?: string }) => {
    const {raw, setRaw, error, setError, commit} = useTypeText(port, setPort);
    const typeStr = formatPortType(portFormat(port));

    return (
        <div className="px-3 py-2 border-b border-[var(--border)] last:border-0">
            <div className="flex items-center justify-between mb-1.5">
                <input aria-label={`Port label for ${port.id}`} title={`Display label only; stable handle: ${port.id}`}
                    className="min-w-0 w-36 text-xs bg-[var(--surface)] border border-[var(--border)] rounded px-2 py-1 text-[var(--text)]"
                    value={port.name === port.id ? "" : port.name} placeholder={label || "Port label"} maxLength={64}
                    onChange={e => setPort({...port, name: e.target.value})} />
                <span className="text-[9px] font-mono text-amber-400 font-bold bg-amber-900/20 border border-amber-700/30 px-1.5 py-0.5 rounded-sm">{typeStr}</span>
            </div>
            {typeSource ? <p className="text-xs text-[var(--text-muted)]">{typeSource}</p> : <input
                value={raw}
                onChange={e => { setRaw(e.target.value); setError(false); }}
                onBlur={e => commit(e.target.value)}
                onKeyDown={e => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }}
                placeholder="fixdt(1,16,0)"
                className={`w-full text-[10px] font-mono border rounded px-2 py-1.5 bg-[var(--surface)] focus:outline-none transition-colors ${
                    error ? "border-red-500/50 text-red-400" : "border-[var(--border)] text-gray-200 focus:border-cyan/50"
                }`}
                spellCheck={false}
            />}
            {error && <p className="text-[8px] text-red-400 mt-0.5 font-mono">e.g. fixdt(1,16,15) · int16 · single</p>}
        </div>
    );
};

const ParamRow = ({ param, spec, setParam }: {
    param: TParam;
    spec?: ParameterContract;
    setParam: (p: TParam) => void;
}) => (
    <div className="flex items-center px-3 py-1.5 gap-2">
        <span className="flex-1 text-[10px] font-mono text-gray-400 truncate">{param.name}</span>
        {typeof param.value === "boolean" ? (
            <input
                type="checkbox"
                checked={param.value}
                onChange={e => setParam({ ...param, value: e.target.checked })}
                className="rounded accent-cyan"
            />
        ) : spec?.type === "enum" && spec.allowed ? (
            <select
                value={String(param.value)}
                onChange={e => setParam({...param, value: e.target.value})}
                className="w-24 rounded border border-[var(--border)] bg-[var(--surface)] px-2 py-1 font-mono text-[9px] text-gray-200 focus:border-cyan/50 focus:outline-none"
            >
                {spec.allowed.map(option => <option key={String(option)} value={String(option)}>{String(option)}</option>)}
            </select>
        ) : typeof param.value === "number" ? (
            <NumInput
                value={param.value}
                min={spec?.minimum ?? (param as any).min ?? Number.MIN_SAFE_INTEGER}
                max={spec?.maximum ?? (param as any).max ?? Number.MAX_SAFE_INTEGER}
                onChange={n => setParam({ ...param, value: n })}
            />
        ) : (
            <input
                type="text"
                value={param.value as string}
                onChange={e => setParam({ ...param, value: e.target.value })}
                className="w-24 text-[9px] font-mono border border-[var(--border)] rounded px-2 py-1 bg-[var(--surface)] text-gray-200 focus:border-cyan/50 focus:outline-none"
                spellCheck={false}
            />
        )}
    </div>
);

/** Choose between a value of the block itself and a parameter of the subsystem around it. */
const ParameterSource = ({param, scope, setParam}: {param: TParam; scope: TParam[]; setParam: (param: TParam) => void}) => {
    const choices = usable(param, scope);
    if (!choices.length && !param.parameter) return null;
    const missing = param.parameter && !choices.some(item => item.id === param.parameter);
    return <div className="flex items-center gap-2 px-3 pb-1.5 text-[9px] text-gray-500">
        <span className="flex-1">Value from</span>
        <select aria-label={`Source of ${param.name || param.id}`} value={param.parameter ?? ""}
            className="max-w-36 rounded border border-[var(--border)] bg-[var(--surface)] px-1 py-0.5 font-mono text-[9px] text-gray-200"
            onChange={event => {
                const source = scope.find(item => item.id === event.target.value);
                setParam(source ? {...param, parameter: source.id, value: source.value} as TParam : unbound(param));
            }}>
            <option value="">this block</option>
            {missing && <option value={param.parameter}>{param.parameter} (missing)</option>}
            {choices.map(item => <option key={item.id} value={item.id}>{item.id}</option>)}
        </select>
    </div>;
};

const BlockDetail = ({
    blockTypeId, description, name, setName,
    inputPorts, setInputPort,
    outputPorts, setOutputPort,
    params, setParam,
    isOpen, onClose,
}: Props) => {
    const readOnly = useGraphReadOnly();
    const scope = useLevelParameters();
    const [saved, setSaved] = useState(false);
    const [tab, setTab] = useState<"config" | "info">("config");
    const savedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
    const contract = getBlockContract(blockTypeId);
    const memory = isRAM(blockTypeId);
    // Older projects retain image-sized RAM until the user explicitly edits Depth.
    const displayedParams = memory
        ? [{...params.find(p => p.id === 'depth'), ...ramDepthParameter(ramDepth(params))} as TParam, ...params.filter(p => p.id !== 'depth')]
        : params;

    // Flash "saved" whenever any value changes
    const markSaved = () => {
        setSaved(true);
        if (savedTimer.current) clearTimeout(savedTimer.current);
        savedTimer.current = setTimeout(() => setSaved(false), 1500);
    };

    const wrap = <T extends any[]>(fn: (...args: T) => void) => (...args: T) => { fn(...args); markSaved(); };

    const TabBtn = ({ id, label }: { id: "config" | "info"; label: string }) => (
        <button
            onClick={() => setTab(id)}
            className={`px-3 py-1.5 text-[8px] font-bold uppercase tracking-widest border-b-2 transition-colors ${
                tab === id ? "text-cyan border-cyan" : "text-gray-600 border-transparent hover:text-gray-400"
            }`}
        >
            {label}
        </button>
    );

    return (
        <NodeToolbar isVisible={isOpen} position={Position.Right} offset={10}>
            <div role="dialog" aria-label={`Configure ${name}`}
                onKeyDown={event => { event.stopPropagation(); if (event.key === "Escape") onClose(); }}
                onKeyUp={event => event.stopPropagation()}
                className="dsp-inspector nodrag nopan nowheel bg-[var(--surface)] border border-[var(--border)] shadow-2xl rounded-md w-80 max-h-[80vh] overflow-y-auto text-xs select-none">

                {/* Header */}
                {contract?.status === "experimental" && <p role="note" className="px-3 py-2 text-xs text-red-500">
                    Experimental block: simulation and HDL generation are unavailable. Build from supported primitives instead.
                </p>}
                <div className="flex items-center justify-between px-3 py-2.5 bg-black/30 border-b border-[var(--border)]">
                    <div className="min-w-0 flex-1 mr-2">
                        <div className="flex items-center gap-2 mb-0.5">
                            <span className="text-[8px] uppercase tracking-[0.2em] text-gray-600 font-bold">{blockTypeId}</span>
                            <span className={`text-[8px] font-mono transition-opacity duration-300 ${saved ? "text-cyan opacity-100" : "opacity-0"}`}>● applied</span>
                        </div>
                        <input
                            readOnly={readOnly}
                            value={name}
                            onChange={e => { setName(sanitizeVerilogId(e.target.value)); markSaved(); }}
                            className={`text-[11px] font-mono bg-transparent border-none outline-none w-full focus:bg-cyan/5 focus:px-1 rounded transition-all ${
                                name && !VERILOG_ID.test(name) ? "text-red-400" : "text-gray-100"
                            }`}
                            title="Verilog identifier"
                            spellCheck={false}
                        />
                        {name && /^[0-9]/.test(name) && (
                            <div className="text-[8px] text-red-400 mt-0.5">Must not start with a digit</div>
                        )}
                    </div>
                    <button aria-label="Close block inspector" onClick={onClose} className="text-gray-600 hover:text-gray-300 text-base leading-none flex-shrink-0 transition-colors">×</button>
                </div>

                {/* Tab bar */}
                <div className="flex border-b border-[var(--border)] bg-black/20">
                    <TabBtn id="config" label="Config" />
                    <TabBtn id="info" label="Info" />
                </div>

                {/* Info tab */}
                {tab === "info" && (
                    <div className="px-3 py-3 max-h-80 overflow-y-auto custom-scrollbar">
                        {description && (
                            <p className="text-[9px] text-gray-400 leading-relaxed mb-3 pb-3 border-b border-[var(--border)]">{description}</p>
                        )}
                        {contract && <section className="mb-3 border-b border-[var(--border)] pb-3" aria-label="Block contract">
                            <div className="mb-2 flex items-center justify-between gap-2">
                                <p className="text-[8px] font-bold uppercase tracking-widest text-gray-600">Hardware contract</p>
                                <span className={`rounded border px-2 py-0.5 text-[10px] font-semibold uppercase ${
                                    contract.status === "verified" ? "border-emerald-500/40 text-emerald-400"
                                    : contract.status === "experimental" ? "border-red-500/40 text-red-400"
                                    : "border-border text-gray-400"
                                }`}>{contract.status}</span>
                            </div>
                            <dl className="grid grid-cols-[1fr_auto] gap-x-3 gap-y-1 text-xs">
                                <dt className="text-gray-500">Latency</dt><dd className="font-mono text-cyan">{describeTiming(contract.timing.latency, params, contract)} cycles</dd>
                                <dt className="text-gray-500">Initiation interval</dt><dd className="font-mono text-cyan">{describeTiming(contract.timing.initiationInterval, params, contract)} cycles</dd>
                                <dt className="text-gray-500">Inference</dt><dd className="font-mono text-gray-300">{contract.inferenceRule}</dd>
                                <dt className="text-gray-500">Synthesis</dt><dd className="font-mono text-gray-300">{contract.implementation.synthesis}</dd>
                            </dl>
                            <p className="mt-2 text-xs leading-relaxed text-gray-500">{contractSignalDescription(contract)}</p>
                        </section>}
                        <p className="text-[8px] font-bold uppercase tracking-widest text-gray-600 mb-2">Data type syntax</p>
                        <code className="block text-[9px] font-mono text-cyan/80 mb-1">fixdt(signed, bits, frac)</code>
                        <ul className="text-[8px] font-mono text-gray-600 mb-3 space-y-0.5">
                            <li><span className="text-gray-500">signed</span> — 1 = signed, 0 = unsigned</li>
                            <li><span className="text-gray-500">bits</span> — word length (1–512)</li>
                            <li><span className="text-gray-500">frac</span> — fraction bits (omit = 0)</li>
                        </ul>
                        <table className="w-full text-[8px] font-mono border-separate" style={{ borderSpacing: "0 3px" }}>
                            <tbody>
                                {FIXDT_SYNTAX.map(([ex, desc]) => (
                                    <tr key={ex}>
                                        <td className="text-cyan/70 pr-2 whitespace-nowrap align-top">{ex}</td>
                                        <td className="text-gray-600 align-top">{desc}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                        <p className="text-[8px] text-gray-700 mt-3 border-t border-[var(--border)] pt-2">
                            Types follow your wires. Set them on inPort blocks, and every block after an edit updates. An output format that you choose stays while the block can use it.
                        </p>
                    </div>
                )}

                {readOnly && <p className="px-3 py-2 text-xs text-[var(--text)]">Library snapshot — inspection only. Break the library link in the parent graph to edit.</p>}
                {tab === "config" && (<fieldset disabled={readOnly}>

                {memory && inputPorts.some(port => portFormat(port).dataType === 'complex') &&
                    <p className="px-3 py-2 text-xs text-[var(--text)]" role="note">
                        Complex storage: I occupies the high bits, Q the low bits of one unsigned word.
                        Initial words are packed unsigned integers. Up to 256 bits per component;
                        packing adds no clock latency.
                    </p>}

                {/* Parameters */}
                {displayedParams.length > 0 && (
                    <div className="border-b border-[var(--border)]">
                        <SectionLabel>Parameters</SectionLabel>
                        {displayedParams.map(param => <Fragment key={param.id}><fieldset disabled={!!param.parameter}><ParamRow
                            param={param}
                            spec={memory && param.id === 'depth' ? {required: false, default: 4, type: 'integer', minimum: 1, maximum: 65536} : contract?.parameters[param.id]}
                            setParam={wrap(setParam)}
                        /></fieldset>
                        <ParameterSource param={param} scope={scope} setParam={wrap(setParam)}/></Fragment>)}
                        {blockTypeId === "fir" && (() => {
                            const error = firCoefficientError(
                                String(params.find(p => p.id === "coefficients")?.value ?? ""),
                                params.some(p => p.id === 'coefficientFractionBits') ? undefined
                                    : Number(params.find(p => p.id === "tapCount")?.value ?? 3),
                            );
                            return error ? <p role="alert" className="px-3 py-1 text-[10px] text-red-400">{error}</p> : null;
                        })()}
                    </div>
                )}

                {/* Inputs */}
                {inputPorts.length > 0 && (
                    <div className="border-b border-[var(--border)]">
                        {/* inPort has no inputs; outPort has one — show fixdt input, no port name */}
                        {blockTypeId === "outPort"
                            ? <PortTypeInput key={inputPorts[0].id} port={inputPorts[0]} setPort={wrap(setInputPort)} />
                            : <>
                                <SectionLabel>Inputs</SectionLabel>
                                {inputPorts.map((port, i) => <PortRow key={port.id} port={port} label={portDisplayName(blockTypeId, port, "input", i)} setPort={wrap(setInputPort)}
                                    typeSource={memory ? ({address: 'Unsigned address; width derived from Depth.', enable: 'Boolean write enable (unsigned 1 bit).', data: 'Type inherited when write data is connected.'}[ramInputRole(blockTypeId, i)]) : undefined} />)}
                              </>
                        }
                    </div>
                )}

                {/* Outputs */}
                {outputPorts.length > 0 && (
                    <div>
                        {/* inPort has one output — show fixdt input, no port name */}
                        {blockTypeId === "inPort"
                            ? <PortTypeInput key={outputPorts[0].id} port={outputPorts[0]} setPort={wrap(setOutputPort)} />
                            : <>
                                <SectionLabel>Outputs</SectionLabel>
                                {outputPorts.map((port, i) => <PortRow key={port.id} port={port} label={portDisplayName(blockTypeId, port, "output", i)} setPort={wrap(setOutputPort)}
                                    typeSource={memory ? (blockTypeId === 'trueDualRAM' && i === 2 ? 'Boolean collision flag (unsigned 1 bit).' : 'Same format as write data.') : undefined} />)}
                              </>
                        }
                    </div>
                )}
                </fieldset>)}

            </div>
        </NodeToolbar>
    );
};

export default BlockDetail;
