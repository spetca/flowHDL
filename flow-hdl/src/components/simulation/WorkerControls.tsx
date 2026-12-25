import {useEffect,useState} from 'react';
import {testQueue} from '../../lib/TestQueue.ts';
import {describeUsage,type Usage} from '../../lib/ComputeLimits.ts';

export function useUsage() {
    const [usage,setUsage]=useState<Usage|undefined>(testQueue.usage);
    const [error,setError]=useState('');
    useEffect(()=>{
        const load=()=>{testQueue.ready().then(()=>setError(''),e=>setError(String(e)));};
        load();
        const release=[testQueue.subscribe(setUsage),window.electronAPI?.onBackendChanged(load)];
        return ()=>{for (const end of release) end?.();};
    },[]);
    return {usage,error};
}

/** Applies until Flow closes, also to a run in progress. Settings keep their value. */
export function WorkerSelect({usage}:{usage?:Usage}) {
    const [error,setError]=useState('');
    return <label className="flex items-center gap-2" title="How many tests run at once, until Flow closes. Change the default in Settings.">Workers
        <select aria-label="Workers" className="settings-button" disabled={!usage} value={testQueue.workers}
            onChange={event=>{
                const value=event.target.value;
                testQueue.setSessionWorkers(value==='auto' ? 'auto' : Number(value)).then(()=>setError(''),e=>setError(String(e)));
            }}>
            <option value="auto">Auto{usage ? ' ('+usage.automaticWorkers+')' : ''}</option>
            {Array.from({length:usage?.cores ?? 0},(_,i)=><option key={i} value={i+1}>{i+1}</option>)}
        </select>
        {error && <span role="alert">{error}</span>}
    </label>;
}

export function UsageLine({usage}:{usage?:Usage}) {
    return usage ? <span aria-label="Compute use" className="text-[var(--muted)]">{describeUsage(usage)}</span> : null;
}
