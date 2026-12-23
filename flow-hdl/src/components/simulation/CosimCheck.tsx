import {useEffect,useRef,useState} from 'react';
import {API_BASE} from '../../lib/ApiBase.ts';
import {simulators,type Simulator,type ToolIdentity} from '../../lib/Cosimulation.ts';

const choices=Object.keys(simulators) as Simulator[];
type Tools=ToolIdentity & {cocotb:boolean;missing:Record<Simulator,string[]>};

export function useSimulator() {
    const [simulator,choose]=useState<Simulator>('icarus');
    const [tools,setTools]=useState<Tools>();
    const [error,show]=useState('');
    const [attempt,retry]=useState(0);
    useEffect(()=>window.electronAPI?.onBackendChanged?.(()=>{
        show(''); setTools(undefined); retry(n=>n+1);
    }),[]);
    useEffect(()=>{
        let active=true;
        async function detect(){
            const response=await fetch(API_BASE+'/health/?tools=1',{signal:AbortSignal.timeout(5000),cache:'no-store'});
            if(!response.ok) throw Error();
            const {capabilities,rtl}=await response.json();
            if(!active) return;
            if(!capabilities?.cosim || !rtl){
                show('Save your project and restart Flow to update the RTL backend.');
                return;
            }
            const available=choices.find(name=>rtl.missing[name].length===0);
            if(available) choose(available);
            setTools(rtl);
        }
        detect().catch(()=>{if(active) show('Could not reach the Flow backend.');});
        return ()=>{active=false;};
    },[attempt]);
    const missing=tools?.missing[simulator] ?? [];
    const ready=!!tools?.cocotb && !missing.length;
    const hint=error || (!tools ? 'Detecting simulators…'
        : !tools.cocotb ? 'Run npm run setup in the Flow folder to install cocotb, then refresh.'
        : missing.length ? 'Missing '+missing.join(', ')+'. Run npm run setup for Icarus or add your simulator to PATH and restart Flow.' : '');
    return {simulator,choose,tools,ready,hint,refresh:()=>{show('');setTools(undefined);retry(n=>n+1);}};
}

export function SimulatorSelect({state,busy}:{state:ReturnType<typeof useSimulator>;busy:boolean}) {
    return <select aria-label="RTL simulator" className="settings-button w-40 max-w-full" disabled={busy || !state.tools}
        value={state.simulator} onChange={event=>state.choose(event.target.value as Simulator)}>
        {choices.map(name=><option key={name} value={name}>
            {simulators[name]}{state.tools?.missing[name].length ? ' · unavailable' : ''}
        </option>)}
    </select>;
}

export function SimulatorOutput({text}:{text:string}) {
    const output=useRef<HTMLPreElement>(null);
    const follow=useRef(true);
    useEffect(()=>{
        if(output.current && follow.current) output.current.scrollTop=output.current.scrollHeight;
    },[text]);
    return <details open className="my-3 border border-border rounded">
        <summary className="cursor-pointer px-3 py-2 text-xs">Simulator output</summary>
        <pre ref={output} aria-label="Simulator output" onScroll={e=>{
            const el=e.currentTarget;
            follow.current=el.scrollHeight-el.scrollTop-el.clientHeight<30;
        }} className="max-h-52 overflow-auto whitespace-pre-wrap break-all bg-black/20 px-3 py-2 font-mono text-xs select-text">{text}</pre>
    </details>;
}
