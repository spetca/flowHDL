import {useEffect, useState, useMemo} from 'react';
import type {TModuleConfig} from '../../types/TModuleConfig.ts';
import {synthesisSnapshot} from '../../lib/SynthesisSnapshot.ts';
import {parseSynthesisReport, type SynthesisResult} from '../../lib/SynthesisReport.ts';

type Target={id:string;name:string;available:boolean;reason?:string};
import SynthesisDetails from './SynthesisDetails.tsx';
import {digest} from '../../lib/RtlTrace.ts';
import {API_BASE} from '../../lib/ApiBase.ts';

type Props={module:TModuleConfig;active:boolean;show:(ids:string[])=>void;highlight:(paths:string[][])=>void};
export default function SynthesisPanel({module,active,show,highlight}:Props) {
    const [parts,setParts]=useState<string[]>([]);
    const [part,setPart]=useState('xc7k480tffg1156-2');
    const [clock,setClock]=useState('125');
    const [ecp,setEcp]=useState('');
    const snapshot=useMemo(()=>synthesisSnapshot(module),[module]);
    const [targets,setTargets]=useState<Target[]>([]);
    const [target,setTarget]=useState('xc7');
    const [busy,setBusy]=useState(false);
    const [error,setError]=useState('');
    const [failureLog,setFailureLog]=useState('');
    const [result,setResult]=useState<SynthesisResult|null>(null);
    const [reportPath,setReportPath]=useState('');
    const selected=targets.find(item=>item.id===target);
    const stale=!!result && (result.snapshot!==snapshot || result.target!==target ||
        (!!result.report.device && result.report.device!==(target==='ecp5'?ecp:part)) ||
        (target!=='xc7' && result.report.clockMHz!==Number(clock)));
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
        try {
            const response=await fetch(`${API_BASE}/api/synthesis/run`,{method:'POST',headers:{'Content-Type':'application/json'},
                body:JSON.stringify({target,kit,part:target==="ecp5"?ecp:part,clockMHz:target==="xc7"?125:Number(clock),module:JSON.parse(captured)})});
            if(kit && response.ok) {
                const link=document.createElement('a');
                link.href=URL.createObjectURL(await response.blob());link.download=part+'-ooc.zip';link.click();
                setTimeout(()=>URL.revokeObjectURL(link.href),60000);
                return;
            }
            const body=await response.json();
            if(!response.ok || !body.success) {setFailureLog(body.log ?? '');throw Error(body.error ?? 'Synthesis failed');}
            setResult({report:body.report,snapshot:captured,target});
        } catch(reason) {setError(String(reason));}
        finally {setBusy(false);}
    };
    const save=async()=>{
        if(!result) return;
        try {
            const content=JSON.stringify({...result.report,target:result.target,editorSnapshot:'sha256:'+await digest(result.snapshot),stale});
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
            if(loaded.snapshot==='sha256:'+await digest(snapshot)) loaded.snapshot=snapshot;
            highlight([]); if(loaded.report.device && loaded.target!=="ecp5")setPart(loaded.report.device); if(loaded.report.clockMHz)setClock(String(loaded.report.clockMHz));setResult(loaded);setTarget(loaded.target);setReportPath(path);setError('');setFailureLog('');
        } catch(reason){setError(`Unable to open report: ${String(reason)}`);}
    };
    return <div className="shrink-0 border-b border-border bg-[var(--surface)] text-xs text-[var(--text)]">
        <p className="px-4 py-2 text-[var(--muted)]">FPGA synthesis{busy ? ' · Running…' : stale ? ' · Stale report' : result ? ' · Complete' : ''}</p>
        <section aria-label="Synthesis utilization" className="max-h-80 overflow-auto px-4 pb-3 space-y-3">
            <div className="flex flex-wrap items-center gap-3">
                <label>Target <select aria-label="Synthesis target" value={target} onChange={event=>setTarget(event.target.value)} disabled={busy}
                    className="ml-2 rounded border border-border bg-[var(--surface)] px-2 py-1">
                    {targets.map(item=><option key={item.id} value={item.id}>{item.name}</option>)}
                </select></label>
                {target!=='ecp5'?<label>Part <select className="bg-[var(--surface)] border border-border p-1" disabled={busy} value={part} onChange={e=>setPart(e.target.value)}>
                    {parts.map(p=><option key={p}>{p}</option>)}</select></label>:<span>{ecp}</span>}
                {target!=='xc7' && <label>Clock <input aria-label="Clock MHz" type="number" min="1" max="1000" step="any"
                    className="w-20 border border-border bg-[var(--surface)] p-1" disabled={busy} value={clock} onChange={e=>setClock(e.target.value)}/> MHz</label>}
                {target==='vivado' && <button disabled={busy} className="text-cyan" onClick={()=>run(true)}>Download Vivado run</button>}
                <button onClick={()=>run()} disabled={busy || !selected?.available} className="rounded border border-cyan/40 bg-cyan/10 text-cyan px-3 py-1.5 disabled:opacity-50">{busy ? 'Synthesizing…' : 'Run Synthesis'}</button>
                {result && <button className="rounded border border-border px-3 py-1.5" onClick={save}>Save report…</button>}
                {window.electronAPI && <button disabled={busy} className="rounded border border-border px-3 py-1.5 disabled:opacity-50" onClick={openReport}>Open report…</button>}
            </div>
            {reportPath && <p className="break-all text-[var(--muted)]">Report file: {reportPath}</p>}
            {selected && !selected.available && target!=='vivado' && <p>On macOS or Linux, run <code>npm run setup:synthesis</code> in the project folder and restart Flow.</p>}
            {!selected?.available && <p role="status">{selected?.reason ?? 'Checking backend synthesis tools…'}</p>}
            {target==="vivado" && <p>Extract the ZIP and run <code>vivado -mode batch -source run.tcl</code> in that folder. Open timing.rpt for routed setup and hold.</p>}
            {busy && <p role="status">Running on the captured graph. You can keep editing.</p>}
            {error && <p role="alert" className="text-[var(--danger)]">{error}</p>}
            {stale && <p role="status" className="text-[var(--danger)]">Graph or settings changed. Run again to update the report.</p>}
            {result && <>
                <SynthesisDetails result={result} stale={stale} show={show} highlight={highlight}/>
                {result.report.unmappedMemoryCells>0 && <p className="text-[var(--danger)]">Warning: unmapped memory cells remain.</p>}
                <details><summary className="cursor-pointer">Tool, raw cells & warnings ({result.report.warnings.length})</summary>
                    <p className="break-all py-1">{result.report.toolVersion}</p><p className="break-all font-mono">{result.report.sourceFingerprint}</p>
                    <pre className="overflow-auto py-2">{JSON.stringify(result.report.cells,null,2)}</pre>
                    {result.report.warnings.map((warning,i)=><p key={i}>{warning}</p>)}
                </details>
            </>}
            {(result?.report.log || failureLog) && <details><summary className="cursor-pointer">Synthesis log (last 64 KiB)</summary><pre className="max-h-48 overflow-auto whitespace-pre-wrap py-2">{result?.report.log || failureLog}</pre></details>}
        </section>
    </div>;
}
