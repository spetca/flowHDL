import './Synthesis.css';
import {useEffect, useState, useMemo} from 'react';
import type {TModuleConfig} from '../../types/TModuleConfig.ts';
import {synthesisSnapshot} from '../../lib/SynthesisSnapshot.ts';
import {partFamily, synthesisTargets, targetParts} from '../../lib/SynthesisTargets.ts';
import {clockEstimate, parseSynthesisReport, type SynthesisResult} from '../../lib/SynthesisReport.ts';

import SynthesisDetails from './SynthesisDetails.tsx';
import {designDigest} from '../../lib/RtlTrace.ts';
import {API_BASE} from '../../lib/ApiBase.ts';

type Availability={id:string;available:boolean;reason?:string};
type Props={module:TModuleConfig;active:boolean;show:(ids:string[],enterModule?:boolean)=>void;highlight:(paths:string[][])=>void};
export default function SynthesisPanel({module,active,show,highlight}:Props) {
    const [listedParts,setListedParts]=useState<Record<string,string>>({}); // By family
    const [typedParts,setTypedParts]=useState<Record<string,string>>({}); // By target
    const [clock,setClock]=useState('125');
    const snapshot=useMemo(()=>synthesisSnapshot(module),[module]);
    const [targets,setTargets]=useState<Availability[]>([]);
    const [target,setTarget]=useState('xc7');
    const facts=synthesisTargets[target];
    const parts=targetParts(target);
    const partOf=(id:string)=>{
        const listed=listedParts[partFamily(id)]??targetParts(id)[0];
        return synthesisTargets[id].anyPart?(typedParts[id]??listed).trim():listed;
    };
    const part=partOf(target);
    const choosePart=(id:string,value:string)=>{
        if(synthesisTargets[id].anyPart) setTypedParts(current=>({...current,[id]:value}));
        else if(targetParts(id).includes(value)) setListedParts(current=>({...current,[partFamily(id)]:value}));
    };
    const [busy,setBusy]=useState(false);
    const [error,setError]=useState('');
    const [failureLog,setFailureLog]=useState('');
    const [result,setResult]=useState<SynthesisResult|null>(null);
    const [reportPath,setReportPath]=useState('');
    const [autoTime,setAutoTime]=useState(true);
    const [routing,setRouting]=useState(false);
    const available=(id:string)=>targets.some(t=>t.id===id && t.available);
    const route=facts.timedBy?.find(available);
    const auto=autoTime && route;
    const selected=targets.find(item=>item.id===target);
    const stale=!!result && (result.snapshot!==snapshot || result.target!==target ||
        (!!result.report.device && result.report.device!==part) ||
        ((facts.timing==='routed'||!!result.report.clockEstimate) && result.report.clockMHz!==Number(clock)));
    useEffect(()=>{if(stale||!active||busy) highlight([])},[stale,active,busy,highlight]);
    useEffect(()=>{
        if(!active) return;
        const controller=new AbortController();
        fetch(`${API_BASE}/api/synthesis/targets`,{signal:controller.signal}).then(async response=>{
            if(!response.ok) throw Error('Unable to discover synthesis targets');
            const data=await response.json();
            setTargets(data.targets);
        }).catch(reason=>{if(!controller.signal.aborted)setError(String(reason));});
        return ()=>controller.abort();
    },[active]);
    const run=async(kit=false)=>{
        setBusy(true);setError('');setFailureLog('');
        if(!kit) {setResult(null);setReportPath('');}
        const captured=snapshot;
        const request=(kind:string)=>fetch(`${API_BASE}/api/synthesis/run`,{method:'POST',headers:{'Content-Type':'application/json'},
                body:JSON.stringify({target:kind,kit,part:partFamily(kind)===partFamily(target)?part:partOf(kind),
                    clockMHz:synthesisTargets[kind].timing==='depth' && !auto?125:Number(clock),module:JSON.parse(captured)})});
        try {
            const response=await request(target);
            if(kit && response.ok) {
                const link=document.createElement('a');
                link.href=URL.createObjectURL(await response.blob());link.download=part+'-ooc.zip';link.click();
                setTimeout(()=>URL.revokeObjectURL(link.href),60000);
                return;
            }
            const body=await response.json();
            if(!response.ok || !body.success) {setFailureLog(body.log ?? '');throw Error(body.error ?? 'Synthesis failed');}
            const report=body.report;
            setResult({report,snapshot:captured,target});
            if (auto) {
                setRouting(true);
                try {
                    const routed=await request(auto);
                    const timing=await routed.json();
                    if (!routed.ok || !timing.success) {
                        setFailureLog(timing.log??'');
                        throw Error(timing.error??'Routing failed');
                    }
                    const estimate=clockEstimate(report,timing.report,auto);
                    setResult({report:{...report,clockEstimate:estimate},snapshot:captured,target});
                } catch(reason) {
                    setError('Timing unavailable ('+synthesisTargets[auto].timingLabel+'). '+String(reason));
                }
            }
        } catch(reason) {setError(String(reason));}
        finally {setRouting(false);setBusy(false);}
    };
    const save=async()=>{
        if(!result) return;
        try {
            const content=JSON.stringify({...result.report,target:result.target,editorSnapshot:'sha256:'+await designDigest(result.snapshot),stale});
            parseSynthesisReport(content); // Save only files this version can reopen.
            if(window.electronAPI) {
                const path=await window.electronAPI.saveFileDialog(`utilization-${result.target}.json`);
                if(path) {await window.electronAPI.writeFile(path,content);setReportPath(path);}
            } else {
                const url=URL.createObjectURL(new Blob([content],{type:'application/json'}));
                const link=document.createElement('a');link.href=url;link.download=`utilization-${result.target}.json`;link.click();
                setTimeout(()=>URL.revokeObjectURL(url),1000);
            }
        } catch(reason){setError(`Unable to save report: ${String(reason)}`);}
    };
    const openReport=async()=>{
        try {
            const electron=window.electronAPI;
            if(!electron) return;
            const path=await electron.openFileDialog({filters:[{name:'Flow utilization report',extensions:['json']}]});
            if(!path) return;
            const separator=Math.max(path.lastIndexOf('/'),path.lastIndexOf('\\'));
            const loaded=parseSynthesisReport(await electron.readProjectText(path.slice(0,separator+1),path.slice(separator+1)));
            if(loaded.snapshot==='sha256:'+await designDigest(snapshot)) loaded.snapshot=snapshot;
            highlight([]); if(loaded.report.device) choosePart(loaded.target,loaded.report.device);
            if(loaded.report.clockMHz)setClock(String(loaded.report.clockMHz));setResult(loaded);setTarget(loaded.target);setReportPath(path);setError('');setFailureLog('');
        } catch(reason){setError(`Unable to open report: ${String(reason)}`);}
    };
    return <div className="synth-pane shrink-0 border-b border-border bg-[var(--surface)] text-xs text-[var(--text)]">
        <section aria-label="Synthesis utilization">
            <div className="synth-controls">
                <div className="synth-fields">
                    <label>Target <select aria-label="Synthesis target" value={target} onChange={event=>setTarget(event.target.value)} disabled={busy}
                        className="synth-target">
                        {targets.map(item=><option key={item.id} value={item.id}>{synthesisTargets[item.id].label}</option>)}
                    </select></label>
                    {facts.anyPart?<label>Part <input type="text" list="synthesis-parts" aria-label="FPGA part"
                        placeholder="Part number" value={typedParts[target]??part} disabled={busy}
                        onFocus={e=>e.target.select()} onChange={e=>choosePart(target,e.target.value)}/>
                        <datalist id="synthesis-parts">{parts.map(p=><option key={p} value={p}/>)}</datalist>
                    </label>:parts.length>1?<label>Part <select disabled={busy} value={part} aria-label="FPGA part" onChange={e=>choosePart(target,e.target.value)}>
                        {parts.map(p=><option key={p}>{p}</option>)}</select></label>:
                        <div>Part <span className="synth-fixed-part">{part}</span></div>}
                    <div className="synth-clock">
                        <div className="synth-clock-label">
                            <label htmlFor="synthesis-clock">Clock</label>
                            {route && <label className="flex items-center gap-1.5">
                                <input type="checkbox" checked={autoTime} disabled={busy} onChange={e=>setAutoTime(e.target.checked)}/>
                                {synthesisTargets[route].timingLabel}
                            </label>}
                        </div>
                        <div className="synth-frequency">
                            <input id="synthesis-clock" aria-label="Clock MHz" type="number" min="1" max="1000" step="any"
                                disabled={busy || (facts.timing==='depth' && !auto)} value={clock} onChange={e=>setClock(e.target.value)}/>
                            <span>MHz</span>
                        </div>
                    </div>
                </div>
                <div className="synth-actions">
                    <button className="synth-run" onClick={()=>run()} disabled={busy || !selected?.available}>{routing ? 'Routing…' : busy ? 'Synthesizing…' : 'Run Synthesis'}</button>
                    <button disabled={busy || !result} onClick={save}>Save report…</button>
                    {window.electronAPI && <button disabled={busy} onClick={openReport}>Open report…</button>}
                    {facts.kit && <button disabled={busy} className="synth-kit" onClick={()=>run(true)}>{facts.kit.label}</button>}
                </div>
            </div>
            {reportPath && <p className="break-all text-[var(--muted)]">Report file: {reportPath}</p>}
            {facts.timedBy && selected?.available && !route && <p>Clock estimate unavailable. It needs one of these targets: {facts.timedBy.map(id=>synthesisTargets[id].label).join(', ')}.</p>}
            {selected && !selected.available && facts.setupScript && <p>On macOS or Linux, run <code>npm run setup:synthesis</code> in the project folder and restart Flow.</p>}
            {!selected?.available && <p role="status">{selected?.reason ?? 'Checking backend synthesis tools…'}</p>}
            {facts.anyPart && <p>{facts.anyPart}</p>}
            {facts.kit && !selected?.available && <p>{facts.kit.help.split('`').map((text,i)=>i%2?<code key={i}>{text}</code>:text)}</p>}
            {busy && !routing && <p role="status">Running on the captured graph. You can keep editing.</p>}
            {error && <p role="alert" className="text-[var(--danger)]">{error}</p>}
            {stale && <p role="status" className="text-[var(--danger)]">Graph or settings changed. Run again to update the report.</p>}
            {routing && <p role="status">Routing the captured graph…</p>}
            {result && <>
                <SynthesisDetails result={result} stale={stale} show={show} highlight={highlight}/>
                {result.report.unmappedMemoryCells>0 && <p className="text-[var(--danger)]">Warning: unmapped memory cells remain.</p>}
                <details><summary className="cursor-pointer">Tool, raw cells & warnings ({result.report.warnings.length})</summary>
                    <p className="break-all py-1">{result.report.toolVersion}</p><p className="break-all font-mono">{result.report.sourceFingerprint}</p>
                    <pre className="overflow-auto py-2">{JSON.stringify(result.report.cells,null,2)}</pre>
                    {result.report.warnings.map((warning,i)=><p key={i}>{warning}</p>)}
                </details>
            </>}
            {(result?.report.log || failureLog) && <details><summary className="cursor-pointer">Synthesis log (last 64 KiB)</summary><pre className="max-h-48 overflow-auto whitespace-pre-wrap py-2">{failureLog || result?.report.log}</pre></details>}
        </section>
    </div>;
}
