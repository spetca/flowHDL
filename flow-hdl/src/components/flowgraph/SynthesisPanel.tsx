import {useEffect, useState} from 'react';
import type {TModuleConfig} from '../../types/TModuleConfig.ts';
import {synthesisSnapshot} from '../../lib/SynthesisSnapshot.ts';
import {parseSynthesisReport, type SynthesisResult} from '../../lib/SynthesisReport.ts';

type Target={id:string;name:string;available:boolean;reason?:string};
const rows=[['logicLUTs','Logic LUTs'],['flipFlops','Registers'],['blockRAM18','18-Kbit block RAMs'],
    ['blockRAM36','36-Kbit block RAMs'],['DSP48','DSP48 blocks']];
const api=()=>window.electronAPI?.apiBase ?? import.meta.env.VITE_API_URL ?? 'http://localhost:3000';

export default function SynthesisPanel({module,active}:{module:TModuleConfig;active:boolean}) {
    const snapshot=synthesisSnapshot(module);
    const [targets,setTargets]=useState<Target[]>([]);
    const [target,setTarget]=useState('xc7');
    const [busy,setBusy]=useState(false);
    const [error,setError]=useState('');
    const [failureLog,setFailureLog]=useState('');
    const [result,setResult]=useState<SynthesisResult|null>(null);
    const [reportPath,setReportPath]=useState('');
    const selected=targets.find(item=>item.id===target);
    const stale=!!result && (result.snapshot!==snapshot || result.target!==target);
    useEffect(()=>{
        if(!active) return;
        const controller=new AbortController();
        fetch(`${api()}/api/synthesis/targets`,{signal:controller.signal}).then(async response=>{
            if(!response.ok) throw Error('Unable to discover synthesis targets');
            setTargets((await response.json()).targets);
        }).catch(reason=>{if(!controller.signal.aborted)setError(String(reason));});
        return ()=>controller.abort();
    },[active]);
    const run=async()=>{
        setBusy(true);setError('');setFailureLog('');setResult(null);setReportPath('');
        const captured=snapshot;
        try {
            const response=await fetch(`${api()}/api/synthesis/run`,{method:'POST',headers:{'Content-Type':'application/json'},
                body:JSON.stringify({target,module:JSON.parse(captured)})});
            const body=await response.json();
            if(!response.ok || !body.success) {setFailureLog(body.log ?? '');throw Error(body.error ?? 'Synthesis failed');}
            setResult({report:body.report,snapshot:captured,target});
        } catch(reason) {setError(String(reason));}
        finally {setBusy(false);}
    };
    const save=async()=>{
        if(!result) return;
        const content=JSON.stringify({...result.report,target:result.target,editorSnapshot:result.snapshot,stale},null,2)+'\n';
        try {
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
            setResult(loaded);setTarget(loaded.target);setReportPath(path);setError('');setFailureLog('');
        } catch(reason){setError(`Unable to open report: ${String(reason)}`);}
    };
    return <div className="shrink-0 border-b border-border bg-[var(--surface)] text-xs text-[var(--text)]">
        <p className="px-4 py-2 text-[var(--muted)]">Optional FPGA synthesis{busy ? ' · Running…' : stale ? ' · Stale report' : result ? ' · Complete' : ''}</p>
        <section aria-label="Synthesis utilization" className="max-h-80 overflow-auto px-4 pb-3 space-y-3">
            <div className="flex flex-wrap items-center gap-3">
                <label>Target <select aria-label="Synthesis target" value={target} onChange={event=>setTarget(event.target.value)} disabled={busy}
                    className="ml-2 rounded border border-border bg-[var(--surface)] px-2 py-1">
                    {targets.map(item=><option key={item.id} value={item.id}>{item.name}</option>)}
                </select></label>
                <button onClick={run} disabled={busy || !selected?.available} className="rounded border border-cyan/40 bg-cyan/10 text-cyan px-3 py-1.5 disabled:opacity-50">{busy ? 'Synthesizing…' : 'Run Synthesis'}</button>
                {result && <button className="rounded border border-border px-3 py-1.5" onClick={save}>Save report…</button>}
                {window.electronAPI && <button disabled={busy} className="rounded border border-border px-3 py-1.5 disabled:opacity-50" onClick={openReport}>Open report…</button>}
            </div>
            {reportPath && <p className="break-all text-[var(--muted)]">Report file: {reportPath}</p>}
            {!selected?.available && <p role="status">{selected?.reason ?? 'Checking backend synthesis tools…'}</p>}
            {busy && <p role="status">Synthesizing this snapshot. You can keep editing; timeout is two minutes.</p>}
            {error && <p role="alert" className="text-[var(--danger)]">{error}</p>}
            {stale && <p role="status" className="text-[var(--danger)]">Stale report — design or target changed. Run again for current usage.</p>}
            {result && <>
                <table aria-label="FPGA resource utilization" className="w-full max-w-xl border-collapse text-left">
                    <caption className="text-left pb-2 text-[var(--muted)]">Mapped resource counts · family only; device capacity and timing are not verified.</caption>
                    <thead><tr className="border-b border-border"><th className="py-2">Resource</th><th className="py-2 text-right">Used</th></tr></thead>
                    <tbody>{rows.map(([key,label])=><tr key={key} className="border-b border-border"><th scope="row" className="py-1.5 font-normal">{label}</th><td className="text-right font-mono tabular-nums">{result.report.resources[key]?.toLocaleString()}</td></tr>)}</tbody>
                </table>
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
