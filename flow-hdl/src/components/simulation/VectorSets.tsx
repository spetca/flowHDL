import {useState} from 'react';
import {Trash2} from 'lucide-react';
import type {VectorSet} from '../../lib/VectorSets.ts';

export default function VectorSets({sets,setSets,inputs,signalUnits,load,valid,busy}:{
    sets:VectorSet[]; setSets:(sets:VectorSet[])=>void; inputs:Record<string,string>; signalUnits:boolean;
    load:(set:VectorSet)=>void; valid:boolean; busy:boolean;
}) {
    const matches=(set:VectorSet)=>set.signalUnits===signalUnits &&
        Object.keys(set.inputs).length===Object.keys(inputs).length &&
        Object.keys(inputs).every(key=>set.inputs[key]===inputs[key]);
    const missing=(set:VectorSet)=>Object.keys(set.inputs).some(key=>!Object.hasOwn(inputs,key));
    const [selected,select]=useState(()=>sets.find(matches)?.name ?? '');
    const [draft,setDraft]=useState<VectorSet>();
    const [name,rename]=useState('');
    const [editing,edit]=useState(false);
    const saved=sets.find(s=>s.name===selected);
    const active=saved && matches(saved);
    const duplicate=sets.some(s=>s.name===name.trim());
    const snapshot=(name:string)=>({name,inputs,signalUnits});
    const choose=(value:string)=>{
        const next=value ? sets.find(s=>s.name===value) : draft;
        if (!next || missing(next)) return;
        if (!active) setDraft(snapshot(selected));
        if (!value) setDraft(undefined);
        select(next.name);
        load(next);
        edit(false);
    };
    const save=()=>{
        if (!valid || duplicate || !name.trim()) return;
        setSets([...sets,snapshot(name.trim())]);select(name.trim());rename('');edit(false);
    };
    return <fieldset disabled={busy} className="flex min-w-0 flex-col gap-2 border-b border-border pb-3">
        <legend className="pb-2 font-medium">Vector set</legend>
        <div className="flex gap-1">
            <select aria-label="Saved vector sets" className="min-w-0 flex-1 rounded border border-border bg-[var(--surface)] p-1"
                value={active ? selected : ''} onChange={e=>choose(e.target.value)}>
                {!active && <option value="">{saved ? selected+' · Modified' : 'Current inputs'}</option>}
                {active && draft && <option value="" disabled={missing(draft)}>Restore previous edits</option>}
                {sets.map(s=><option key={s.name} value={s.name} disabled={missing(s)}>{s.name}{missing(s)?' · Missing inputs':''}</option>)}
            </select>
            {active && <button aria-label={'Remove '+selected} title="Remove saved set" onClick={()=>{
                if (window.confirm('Remove '+selected+' from this project?')) {setSets(sets.filter(s=>s!==saved));select('');}
            }}><Trash2 size={14}/></button>}
        </div>
        {!editing ? <div className="flex flex-wrap items-center gap-1">
            {saved && !active && <button disabled={!valid || missing(saved)} onClick={()=>{
                if (window.confirm('Replace the saved inputs in '+saved.name+'?')) setSets(sets.map(s=>s===saved?snapshot(s.name):s));
            }}>Update set</button>}
            <button disabled={!valid} onClick={()=>edit(true)}>{saved?'Save as…':'Save vector set'}</button>
            {active && <span className="ml-auto text-[var(--muted)]" role="status">Loaded</span>}
        </div> : <>
            <input autoFocus aria-label="Vector set name" placeholder="Name this input sequence" maxLength={80}
                className="rounded border border-border bg-[var(--surface)] p-1" value={name} onChange={e=>rename(e.target.value)}
                onKeyDown={e=>{e.stopPropagation();if(e.key==='Enter')save();if(e.key==='Escape')edit(false);}}/>
            {duplicate && <span>Choose a different name.</span>}
            <div className="flex gap-1"><button disabled={!valid || duplicate || !name.trim()} onClick={save}>Save set</button>
                <button onClick={()=>edit(false)}>Cancel</button></div>
        </>}
    </fieldset>;
}
