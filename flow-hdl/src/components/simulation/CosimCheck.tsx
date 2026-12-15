import {useState} from 'react';
import {API_BASE} from '../../lib/ApiBase.ts';
import type {ScriptCapture} from '../../lib/ScriptCapture.ts';

type Report = {
    error?:string;
    rtlMatches:boolean;
    clocks:number;
    outputs:number;
    mismatch?:{port:string;sample:number;actual:string;expected:string};
};

export default function CosimCheck({captures,results}:{captures:ScriptCapture[];results:string}) {
    const [simulator,choose]=useState('icarus');
    const [index,pick]=useState(0);
    const [busy,setBusy]=useState(false);
    const [message,show]=useState('');
    const check=async()=>{
        setBusy(true);
        show('Checking the recorded design…');
        try {
            // Vite can reload the editor while Electron still runs an older Python process.
            const health=await fetch(API_BASE+'/health/', {signal:AbortSignal.timeout(4000)});
            if(!health.ok) throw Error('Flow backend unavailable. Restart Flow and try again.');
            if(!(await health.json()).capabilities?.cosim) {
                throw Error('This backend lacks Check RTL. Save your project, quit Flow completely, then relaunch it.');
            }
            const capture=captures[index];
            const recorded=JSON.parse(results).captures[index];
            const response=await fetch(API_BASE+'/api/scripts/cosim',{
                method:'POST',headers:{'Content-Type':'application/json'},
                body:JSON.stringify({simulator, module:recorded.module, clocks:capture.clocks,
                    designRevision:capture.designRevision, signals:capture.signals,
                    reset:recorded.request.controls?.reset ?? []})
            });
            const report:Report=await response.json();
            if(!response.ok || report.error) throw Error(report.error || 'RTL check failed');
            const diff=report.mismatch;
            if(diff) show(`Mismatch on ${diff.port} at sample ${diff.sample}. Model ${diff.expected}, RTL ${diff.actual}.`);
            else if(report.rtlMatches) show(`RTL matches · ${report.clocks} samples · ${report.outputs} output signals`);
            else show('Incomplete RTL comparison');
        } catch(error) {show(error instanceof Error ? error.message : String(error));}
        finally {setBusy(false);}
    };
    return <div className="mt-3 flex flex-wrap items-center gap-2">
        <label>RTL co-simulation <select aria-label="RTL simulator" className="bg-[var(--surface)] p-1"
            disabled={busy} value={simulator} onChange={event=>{choose(event.target.value);show('');}}>
            <option value="icarus">Icarus Verilog</option>
            <option value="verilator">Verilator</option>
            <option value="questa">QuestaSim (experimental)</option>
        </select></label>
        {captures.length>1 && <select aria-label="RTL capture" disabled={busy} className="bg-[var(--surface)] p-1"
            value={index} onChange={event=>{pick(Number(event.target.value));show('');}}>
            {captures.map((capture,i)=><option value={i} key={capture.id}>{capture.id} · {capture.clocks} samples</option>)}
        </select>}
        <button className="settings-button" disabled={busy} onClick={check}>Check RTL</button>
        <span role="status" aria-label="RTL comparison" className="whitespace-normal">{message || 'Replay this capture with cocotb.'}</span>
    </div>;
}
