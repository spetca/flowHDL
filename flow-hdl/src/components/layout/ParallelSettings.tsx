import {useEffect,useState} from 'react';
import {testQueue} from '../../lib/TestQueue.ts';
import {gibibytes,readLimits,type ComputeLimits} from '../../lib/ComputeLimits.ts';
import {useUsage} from '../simulation/WorkerControls.tsx';

type Form={workers:string;memory:string;minutes:string;questa:string};
const toForm=(limits:ComputeLimits):Form=>({
    workers:limits.workers ? String(limits.workers) : '',memory:limits.memoryMiB ? String(limits.memoryMiB/1024) : '',
    minutes:limits.timeSeconds ? String(limits.timeSeconds/60) : '',questa:String(limits.questaRuns ?? 1)});

/** Blank fields mean Auto, half of the memory and no time limit. */
export function toLimits(form:Form):ComputeLimits {
    const scaled=(text:string,factor:number)=>{
        if (!text.trim()) return undefined;
        const value=Math.round(Number(text)*factor);
        if (!Number.isFinite(value) || value<1) throw Error('Enter positive numbers, or leave a field blank.');
        return value;
    };
    return {workers:scaled(form.workers,1),memoryMiB:scaled(form.memory,1024),timeSeconds:scaled(form.minutes,60),questaRuns:scaled(form.questa,1) ?? 1};
}

export default function ParallelSettings() {
    const {usage,error}=useUsage();
    const [form,setForm]=useState<Form>(toForm({}));
    const [saving,setSaving]=useState(false);
    const [message,setMessage]=useState('');
    useEffect(()=>{
        window.electronAPI?.getPreferences().then(p=>setForm(toForm(readLimits(p.testLimits)))).catch(e=>setMessage(String(e)));
    },[]);
    const change=(key:keyof Form)=>(event:{target:{value:string}})=>{setForm({...form,[key]:event.target.value});setMessage('');};
    const save=async()=>{
        setSaving(true);setMessage('');
        try {
            const limits=toLimits(form);
            await testQueue.setLimits(limits); // The backend checks the values before they are stored.
            await window.electronAPI?.setPreferences({testLimits:limits});
            setMessage(window.electronAPI ? 'Saved. The new limits apply now.' : 'Applied for this session. The desktop app can save these limits.');
        } catch(e) {setMessage('Not saved: '+(e instanceof Error ? e.message : String(e)));}
        finally {setSaving(false);}
    };
    const box='w-32 rounded border border-border bg-[var(--sidebar)] px-3 py-2 text-xs';
    const field=(key:'memory'|'minutes'|'questa',label:string,placeholder:string,hint:string)=>
        <label className="mt-3 flex items-start justify-between gap-4"><span>{label}<small className="mt-1 block text-xs text-[var(--muted)]">{hint}</small></span>
            <input aria-label={label} type="number" min="0" step="any" value={form[key]} placeholder={placeholder} disabled={saving} onChange={change(key)} className={box}/></label>;
    return <section className="settings-section" aria-label="Parallel tests">
        <h3>Parallel tests</h3>
        <p className="mb-3 text-xs text-[var(--muted)]">{usage ? usage.cores+' cores and '+gibibytes(usage.installedMiB)+' GB found. Auto runs up to '
            +usage.automaticWorkers+(usage.automaticWorkers===1 ? ' case at once.' : ' cases at once.') : error || 'Detecting this computer…'}</p>
        <label className="flex items-start justify-between gap-4"><span>Workers<small className="mt-1 block text-xs text-[var(--muted)]">Tests, sweep cases and RTL checks that run at once.</small></span>
            <select aria-label="Default workers" value={form.workers} disabled={saving || !usage} onChange={change('workers')} className={box}>
                <option value="">Auto</option>
                {Array.from({length:usage?.cores ?? 0},(_,i)=><option key={i} value={i+1}>{i+1}</option>)}
            </select></label>
        {field('memory','Memory limit (GB)',usage ? gibibytes(usage.installedMiB/2) : '','For all running tests together. Blank uses half of the installed memory.')}
        {field('minutes','Stop a case after (minutes)','Never','Blank lets tests run for as long as they need.')}
        {field('questa','QuestaSim runs at once','1','Keep this within your simulator licenses.')}
        <p className="mt-3 text-xs text-[var(--muted)]">These limits stay on this computer. Projects do not contain them.</p>
        <button disabled={saving} onClick={()=>void save()} className="settings-button mt-3 text-cyan">{saving ? 'Saving…' : 'Save test limits'}</button>
        {message && <p role="status" className="mt-3 break-words text-xs">{message}</p>}
    </section>;
}
