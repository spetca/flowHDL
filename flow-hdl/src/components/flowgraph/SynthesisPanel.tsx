import './Synthesis.css';
import {useEffect, useState, useMemo} from 'react';
import type {TModuleConfig} from '../../types/TModuleConfig.ts';
import {synthesisSnapshot} from '../../lib/SynthesisSnapshot.ts';
import {clockEstimate, parseSynthesisReport, type SynthesisResult} from '../../lib/SynthesisReport.ts';

type Target={id:string;name:string;available:boolean;reason?:string};
import SynthesisDetails from './SynthesisDetails.tsx';
import {designDigest} from '../../lib/RtlTrace.ts';
import {API_BASE} from '../../lib/ApiBase.ts';

type Props={module:TModuleConfig;active:boolean;show:(ids:string[],enterModule?:boolean)=>void;highlight:(paths:string[][])=>void};
export default function SynthesisPanel({module,active,show,highlight}:Props) {
    const [parts,setParts]=useState<string[]>([]);
    const [yosysPart,setYosysPart]=useState('xc7k480tffg1156-2');
    const [vivadoPart,setVivadoPart]=useState<string|null>(null);
    const [clock,setClock]=useState('125');
    const [ecp,setEcp]=useState('');
    const snapshot=useMemo(()=>synthesisSnapshot(module),[module]);
    const [targets,setTargets]=useState<Target[]>([]);
    const [target,setTarget]=useState('xc7');
    const part=target==='vivado'?(vivadoPart??yosysPart).trim():yosysPart;
    const [busy,setBusy]=useState(false);
    const [error,setError]=useState('');
    const [failureLog,setFailureLog]=useState('');
    const [result,setResult]=useState<SynthesisResult|null>(null);
    const [reportPath,setReportPath]=useState('');
    const [autoTime,setAutoTime]=useState(true);
    const [routing,setRouting]=useState(false);
    const available=(id:string)=>targets.some(t=>t.id===id && t.available);
    const route=available('vivado')?'vivado':available('ecp5')?'ecp5':null;
    const auto=target==='xc7' && autoTime && route;
    const selected=targets.find(item=>item.id===target);
    const stale=!!result && (result.snapshot!==snapshot || result.target!==target ||
        (!!result.report.device && result.report.device!==(target==='ecp5'?ecp:part)) ||
        ((target!=='xc7'||!!result.report.clockEstimate) && result.report.clockMHz!==Number(clock)));
    useEffect(()=>{if(stale||!active||busy) highlight([])},[stale,active,busy,highlight]);
    useEffect(()=>{
        if(!active) return;
        const controller=new AbortController();
        fetch(`${API_BASE}/api/synthesis/targets`,{signal:controller.signal}).then(async response=>{
            if(!response.ok) throw Error('Unable to discover synthesis targets');
            const data=await response.json();
            setTargets(data.targets);setParts(data.parts);setEcp(data.ecp5Part);
        }).catch(reason=>{if(!controller.signal.aborted)setError(String(reason));});
        return ()=>controller.abort();
    },[active]);
    const run=async(kit=false)=>{
        setBusy(true);setError('');setFailureLog('');
        if(!kit) {setResult(null);setReportPath('');}
        const captured=snapshot;
        const request=(kind:string)=>fetch(`${API_BASE}/api/synthesis/run`,{method:'POST',headers:{'Content-Type':'application/json'},
                body:JSON.stringify({target:kind,kit,part:kind==='ecp5'?ecp:part,
                    clockMHz:kind==='xc7' && !auto?125:Number(clock),module:JSON.parse(captured)})});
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
                    setError('Timing unavailable ('+(auto==='ecp5'?'ECP5 reference':'Vivado')+'). '+String(reason));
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
            highlight([]); if(loaded.report.device && loaded.target==='vivado') setVivadoPart(loaded.report.device);
            if(loaded.report.device && loaded.target==='xc7') setYosysPart(loaded.report.device);
            if(loaded.report.clockMHz)setClock(String(loaded.report.clockMHz));setResult(loaded);setTarget(loaded.target);setReportPath(path);setError('');setFailureLog('');
        } catch(reason){setError(`Unable to open report: ${String(reason)}`);}
    };
    return <div className="synth-pane shrink-0 border-b border-border bg-[var(--surface)] text-xs text-[var(--text)]">
        <section aria-label="Synthesis utilization">
            <div className="synth-controls">
                <div className="synth-fields">
                    <label>Target <select aria-label="Synthesis target" value={target} onChange={event=>setTarget(event.target.value)} disabled={busy}
                        className="synth-target">
                        {targets.map(item=><option key={item.id} value={item.id}>{item.id==='xc7'?'Yosys · 7-series':item.id==='vivado'?'Vivado · OOC':item.name}</option>)}
                    </select></label>
                    {target==='vivado'?<label>Part <input type="text" list="vivado-parts" aria-label="FPGA part"
                        placeholder="Vivado part number" value={vivadoPart??yosysPart} disabled={busy}
                        onFocus={e=>e.target.select()} onChange={e=>setVivadoPart(e.target.value)}/>
                        <datalist id="vivado-parts">{parts.map(p=><option key={p} value={p}/>)}</datalist>
                    </label>:target==='xc7'?<label>Part <select disabled={busy} value={part} aria-label="FPGA part" onChange={e=>setYosysPart(e.target.value)}>
                        {parts.map(p=><option key={p}>{p}</option>)}</select></label>:
                        <div>Part <span className="synth-fixed-part">{ecp}</span></div>}
                    <div className="synth-clock">
                        <div className="synth-clock-label">
                            <label htmlFor="synthesis-clock">Clock</label>
                            {target==='xc7' && route && <label className="flex items-center gap-1.5">
                                <input type="checkbox" checked={autoTime} disabled={busy} onChange={e=>setAutoTime(e.target.checked)}/>
                                {route==='vivado'?'Vivado timing':'ECP5 timing'}
                            </label>}
                        </div>
                        <div className="synth-frequency">
                            <input id="synthesis-clock" aria-label="Clock MHz" type="number" min="1" max="1000" step="any"
                                disabled={busy || (target==='xc7' && !auto)} value={clock} onChange={e=>setClock(e.target.value)}/>
                            <span>MHz</span>
                        </div>
                    </div>
                </div>
                <div className="synth-actions">
                    <button className="synth-run" onClick={()=>run()} disabled={busy || !selected?.available}>{routing ? 'Routing…' : busy ? 'Synthesizing…' : 'Run Synthesis'}</button>
                    <button disabled={busy || !result} onClick={save}>Save report…</button>
                    {window.electronAPI && <button disabled={busy} onClick={openReport}>Open report…</button>}
                    {target==='vivado' && <button disabled={busy} className="synth-kit" onClick={()=>run(true)}>Download Vivado run</button>}
                </div>
            </div>
            {reportPath && <p className="break-all text-[var(--muted)]">Report file: {reportPath}</p>}
            {target==='xc7' && selected?.available && !route && <p>Clock estimate unavailable. Install Vivado for this part or nextpnr-ecp5 for an ECP5 reference.</p>}
            {selected && !selected.available && target!=='vivado' && <p>On macOS or Linux, run <code>npm run setup:synthesis</code> in the project folder and restart Flow.</p>}
            {!selected?.available && <p role="status">{selected?.reason ?? 'Checking backend synthesis tools…'}</p>}
            {target==="vivado" && <p>Enter the full part name from Vivado, including package and speed grade.</p>}
            {target==="vivado" && !selected?.available && <p>Extract the ZIP and run <code>vivado -mode batch -source run.tcl</code> in that folder. Open timing.rpt for routed setup and hold.</p>}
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
