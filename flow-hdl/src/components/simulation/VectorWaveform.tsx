import React, {useEffect, useLayoutEffect, useMemo, useRef, useState} from "react";
import {ChevronLeft, ChevronRight, Minus, Plus, Undo2, X} from "lucide-react";
import {formatSample as fmtValue, sampleRange, type Sample, type WaveFormat as WaveFmt} from "../../lib/SimulationTrace.ts";
import {visibleSignalsAt} from "../../lib/SignalNames.ts";
import type {VectorPlayback} from "./useVectorWaveform.ts";
import "./VectorWaveform.css";

const WAVE_COLOR = "var(--wave)"
const ROW_H = 36;
const LABEL_W = 192;
const BUS_BAND = 10;
const BUS_XING = 5;
const FMTS: WaveFmt[] = ["dec", "hex", "bin"];

function binaryPath(values: Sample[], ppt: number): string {
    if (!values.length) return "";
    const HI = ROW_H * 0.18;
    const LO = ROW_H * 0.82;
    let d = `M 0 ${(values[0] === "1" ? HI : LO).toFixed(1)}`;
    for (let i = 1; i < values.length; i++) {
        const x = (i * ppt).toFixed(1);
        if (values[i] !== values[i - 1]) d += ` H ${x} V ${(values[i] === "1" ? HI : LO).toFixed(1)}`;
    }
    d += ` H ${(values.length * ppt).toFixed(1)}`;
    return d;
}

function sequentialClockPath(clocks: number, ppt: number, preEdge: boolean): string {
    // Each batch sample = one full clock period (ctx.tick() advances one full period).
    // Sample intervals start low. Post-edge captures start on a rising edge.
    const HI = ROW_H * 0.18;
    const LO = ROW_H * 0.82;
    let d = `M 0 ${LO}`;
    for (let i = 0; i < clocks; i++) {
        const xMid = ((i + 0.5) * ppt).toFixed(1);
        const xEnd = ((i + 1) * ppt).toFixed(1);
        d += preEdge
            ? ` H ${xMid} V ${HI} H ${xEnd} V ${LO}`
            : ` V ${HI} H ${xMid} V ${LO} H ${xEnd}`;
    }
    return d;
}

function renderBusSegments(values: Sample[], ppt: number, color: string, fmt: WaveFmt): React.ReactElement[] {
    const MID = ROW_H / 2;
    const top = MID - BUS_BAND;
    const bot = MID + BUS_BAND;
    const out: React.ReactElement[] = [];
    let start = 0;
    for (let i = 1; i <= values.length; i++) {
        if (i === values.length || values[i] !== values[start]) {
            const x0 = start * ppt;
            const x1 = i * ppt;
            const w = x1 - x0;
            const xing = Math.min(BUS_XING, w / 2);
            const d = [
                `M ${x0.toFixed(1)},${MID}`,
                `L ${(x0 + xing).toFixed(1)},${top}`,
                `H ${(x1 - xing).toFixed(1)}`,
                `L ${x1.toFixed(1)},${MID}`,
                `L ${(x1 - xing).toFixed(1)},${bot}`,
                `H ${(x0 + xing).toFixed(1)} Z`,
            ].join(" ");
            out.push(<path key={`s${start}`} d={d} fill={color} fillOpacity={0.09} stroke={color} strokeWidth={1} strokeLinejoin="round" />);
            const text = fmtValue(values[start], fmt);
            if (w >= text.length * 7 + 14) {
                out.push(
                    <text key={`l${start}`} x={((x0 + x1) / 2).toFixed(1)} y={(MID + 3.5).toFixed(1)}
                        textAnchor="middle" fill={color} fontSize={9} fontFamily="monospace" style={{ userSelect: "none" }}>
                        {text}
                    </text>
                );
            }
            start = i;
        }
    }
    return out;
}

// Returns the smallest "nice" step number (1, 2, 5, 10, 20, 50, …) >= minStep
function niceStep(minStep: number): number {
    if (minStep <= 1) return 1;
    const exp = Math.floor(Math.log10(minStep));
    const base = Math.pow(10, exp);
    for (const m of [1, 2, 5, 10]) {
        if (base * m >= minStep) return base * m;
    }
    return base * 10;
}

type TraceProps = {values?:Sample[]; left:number; right:number; ppt:number; fmt?:WaveFmt; preEdge?:boolean};

const Trace = React.memo(function Trace({values,left,right,ppt,fmt="dec",preEdge}:TraceProps) {
    const binary = useMemo(() => {
        if (!values?.length) return false;
        const [low,high] = sampleRange(values);
        return (low === "0" || low === "1") && (high === "0" || high === "1");
    },[values]);
    const samples = values?.slice(left,right);
    return <svg width={(right-left)*ppt} height={ROW_H} style={{marginLeft:left*ppt}}>
        {!samples ? <path d={sequentialClockPath(right-left,ppt,!!preEdge)} fill="none" stroke="var(--accent)"/>
            : binary ? <path d={binaryPath(samples,ppt)} fill="none" stroke={WAVE_COLOR}/>
            : renderBusSegments(samples,ppt,WAVE_COLOR,fmt)}
    </svg>;
});

export default function VectorWaveform({playback, prefix}: {playback:VectorPlayback; prefix:string|null}) {
    const {batch, index, liveClock, seek, close} = playback;
    const {clocks} = batch;
    // Clock 1 is the sample shown by the first Step 1 clock, before the rising edge.
    const first = (batch.firstSample ?? 0) + 1;
    const last = first + clocks - 1;
    const current = index ?? (playback.following ? clocks-1 : null);
    const scroll = useRef<HTMLDivElement>(null);
    const [width,setWidth] = useState(0);
    const [offset,setOffset] = useState(0);
    const [scale,setScale] = useState<number|null>(null);
    const [search,setSearch] = useState("");
    const [formats,setFormats] = useState(new Map<string,WaveFmt>());
    const [hidden,setHidden] = useState<Set<string>>(new Set());
    const [order,setOrder] = useState<string[]>([]);
    const drag = useRef<string|null>(null);
    const [draft,setDraft] = useState<string|null>(null);
    const signals = useMemo(()=>visibleSignalsAt(batch.signals,batch.probeManifest ?? [],prefix),[batch,prefix]);
    const interpreted = useMemo(()=>batch.interpreted && visibleSignalsAt(batch.interpreted,batch.probeManifest ?? [],prefix),[batch,prefix]);
    const names = useMemo(()=>{
        const seen = new Set(order);
        return [...order.filter(name=>Object.hasOwn(signals,name)), ...Object.keys(signals).filter(name=>!seen.has(name))];
    },[order,signals]);
    const shown = names.filter(name=>name.toLowerCase().includes(search.toLowerCase()));

    useLayoutEffect(()=>{
        const node=scroll.current!;
        const measure=()=>setWidth(node.clientWidth);
        const observer = new ResizeObserver(measure);
        observer.observe(node);
        measure();
        const wheel = (e:WheelEvent) => { if(e.ctrlKey || e.metaKey) e.preventDefault(); };
        node.addEventListener("wheel",wheel,{passive:false});
        return ()=>{observer.disconnect();node.removeEventListener("wheel",wheel);};
    },[]);
    const plotWidth = Math.max(1,width-LABEL_W);
    const fit = Math.max(1,plotWidth/clocks);
    const ppt = Math.max(fit,scale ?? fit);
    // Bound SVG work to the visible clocks even when a recording has 100,000 samples.
    const left = Math.max(0,Math.min(clocks-1,Math.floor(offset/ppt)-1));
    const right = Math.min(clocks,Math.ceil((offset+plotWidth)/ppt)+1);
    const step = niceStep(Math.max(1,Math.max(54,String(last).length*8+12)/ppt));
    const ticks = [];
    for(let t=Math.ceil(left/step)*step;t<right;t+=step) ticks.push(t);
    const zoom = (factor:number,x=plotWidth/2) => {
        const next = Math.max(fit,Math.min(4096,ppt*factor));
        setScale(next);
        requestAnimationFrame(()=>{if(scroll.current) scroll.current.scrollLeft=(offset+x)*next/ppt-x;});
    };
    useLayoutEffect(()=>{
        const node=scroll.current;
        if (!node || current===null) return;
        const x=(current+0.5)*ppt;
        if (x<node.scrollLeft || x>=node.scrollLeft+plotWidth) node.scrollLeft=x-plotWidth/2;
    },[current,plotWidth,ppt]);
    const point = (event:React.PointerEvent<HTMLDivElement>) => {
        const node=event.currentTarget;
        const rect=node.getBoundingClientRect();
        if(event.clientY >= rect.top + node.clientHeight) return;
        const x=event.clientX-rect.left-LABEL_W;
        if(x<0 || x>=plotWidth) return;
        const tick=Math.floor((x+node.scrollLeft)/ppt);
        if (tick>=clocks) return;
        if(event.type==="pointerdown") {
            node.setPointerCapture(event.pointerId);
            node.focus({preventScroll:true});
        }
        if(tick!==index) seek(tick);
    };
    const move = (delta:number) => seek(current===null ? (delta<0 ? clocks-1 : 0) : current+delta);
    const commit = () => {
        if(draft?.trim() && Number.isSafeInteger(Number(draft))) seek(Number(draft)-first);
        setDraft(null);
    };
    const trace = {left,right,ppt};

    return <section className="dsp-waveforms vector-wave" aria-label="Hardware waveform viewer"
        onKeyDown={e=>{
            e.stopPropagation();
            if ((e.target as HTMLElement).matches("input,select")) return;
            switch(e.key) {
                case "ArrowLeft": move(-1); break;
                case "ArrowRight": move(1); break;
                case "Home": seek(0); break;
                case "End": seek(clocks-1); break;
                case "Escape": seek(null); break;
                default: return;
            }
            e.preventDefault();
        }}>
        <div className="wave-tools">
            <strong>Waveform</strong>
            <div className="wave-group">
                <button aria-label="Previous recorded clock" disabled={current===0} onClick={()=>move(-1)}><ChevronLeft size={15}/></button>
                <label>Clock <input aria-label="Recorded clock" type="text" inputMode="numeric"
                    value={draft ?? (current===null ? "" : first+current)}
                    onFocus={e=>e.target.select()} onChange={e=>setDraft(e.target.value)} onBlur={commit}
                    onKeyDown={e=>{
                        if(e.key==="Enter") e.currentTarget.blur();
                        if(e.key==="Escape") setDraft(null);
                    }}/> <span>/ {last}</span></label>
                <button aria-label="Next recorded clock" disabled={current===clocks-1} onClick={()=>move(1)}><ChevronRight size={15}/></button>
            </div>
            <button className="wave-live" aria-label="Return to live simulation" title={"Return to live clock "+liveClock+" (Esc)"}
                disabled={index===null} onClick={()=>seek(null)}>{index!==null && <Undo2 size={13} aria-hidden="true"/>}Live · {liveClock}</button>
            <input type="search" aria-label="Filter waveform signals" placeholder="Find signal…" value={search}
                onChange={event=>setSearch(event.target.value)}/>
            <div className="wave-group">
                <button aria-label="Zoom out" disabled={ppt<=fit} onClick={()=>zoom(1/1.5)}><Minus size={13}/></button>
                <button title="Fit recording to the available width" onClick={()=>setScale(null)}>Fit</button>
                <button aria-label="Zoom in" onClick={()=>zoom(1.5)}><Plus size={13}/></button>
            </div>
            <button aria-label="Close waveform" onClick={close}><X size={15}/></button>
        </div>

        <div className="wave-scroll custom-scrollbar" ref={scroll} tabIndex={0} aria-label="Recorded vector signals"
            onScroll={event=>setOffset(event.currentTarget.scrollLeft)}
            onPointerDown={event=>{if(event.button===0) point(event);}}
            onPointerMove={event=>{if(event.currentTarget.hasPointerCapture(event.pointerId)) point(event);}}
            onWheel={event=>{
                if(event.ctrlKey || event.metaKey) zoom(event.deltaY<0 ? 1.35 : 1/1.35,
                    Math.max(0,event.clientX-event.currentTarget.getBoundingClientRect().left-LABEL_W));
            }}>
            <div className="wave-table" style={{width:LABEL_W+Math.round(clocks*ppt),"--label":LABEL_W+"px"} as React.CSSProperties}>
                <div className="wave-axis">
                    <div className="wave-label">{batch.sequential ? "Before rising edge" : "Settled values"}</div>
                    {ticks.map(t=><span key={t} style={{left:LABEL_W+t*ppt}}>{t+first}</span>)}
                </div>
                {batch.sequential && <div className="wave-row">
                    <div className="wave-label">clk</div>
                    <Trace {...trace} preEdge={batch.samplePhase==="pre_edge"}/>
                </div>}
                {shown.map(name=>{
                    const fmt = formats.get(name) ?? "dec";
                    const values = signals[name];
                    const value = current===null || hidden.has(name) ? "" : fmtValue(values[current],fmt);
                    const actual = current===null ? undefined : interpreted?.[name]?.[current];
                    return <div key={name} className="wave-row">
                        <div className="wave-label" draggable
                            onDragStart={e=>{drag.current=name;e.dataTransfer.effectAllowed="move";}}
                            onDragEnd={()=>{drag.current=null;}}
                            onDragOver={e=>e.preventDefault()}
                            onDrop={e=>{
                                e.preventDefault();
                                const next=names.slice(), from=next.indexOf(drag.current ?? "");
                                if(from<0) return;
                                next.splice(from,1);next.splice(names.indexOf(name),0,names[from]);setOrder(next);
                            }}>
                            <button className="wave-visibility" aria-label={(hidden.has(name)?"Show ":"Hide ")+name}
                                aria-pressed={!hidden.has(name)} onClick={()=>{
                                    const next=new Set(hidden);
                                    if(!next.delete(name)) next.add(name);
                                    setHidden(next);
                                }}/>
                            <div className="min-w-0 flex-1">
                                <div className="truncate" title={name}>{name}</div>
                                <div className="wave-value truncate" title={actual===undefined ? value : value+" ("+actual+")"}>{value}</div>
                            </div>
                            {!hidden.has(name) && <button className="wave-format" title={"Change display format for "+name}
                                onClick={()=>setFormats(new Map(formats).set(name,FMTS[(FMTS.indexOf(fmt)+1)%FMTS.length]))}>{fmt}</button>}
                        </div>
                        {!hidden.has(name) && <Trace values={values} {...trace} fmt={fmt}/>}
                    </div>;
                })}
                {shown.length===0 && <div className="p-2">No matching signals</div>}
                {current!==null && <div className="wave-cursor" style={{left:LABEL_W+current*ppt,width:ppt}}/>}
            </div>
        </div>
    </section>;
}
