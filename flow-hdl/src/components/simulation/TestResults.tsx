import {useEffect,useState} from 'react';
import type {TTest} from '../../types/TTest.ts';
import type {TCenterTab} from '../../types/TCenterTab.ts';
import type {ElectronAPI} from '../../types/electron';
import {duration} from '../../lib/TestMeta.ts';
import {digest} from '../../lib/RtlTrace.ts';
import {parseSavedRun} from '../../lib/SavedRun.ts';
import {emitter} from '../../events/Emitter.ts';
import CosimCheck from './CosimCheck.tsx';

type Row=Awaited<ReturnType<ElectronAPI['listSavedRuns']>>[number];
const labels={idle:'Not run',running:'Running',pass:'Pass',fail:'Fail',error:'Error',unknown:'Unknown'};
const colors={idle:'',running:'text-cyan',pass:'text-[var(--wave)]',fail:'text-red-400',error:'text-amber-500',unknown:''};

export default function TestResults({tests,projectPath,designKey,openTab,run,selected,select}:{
    tests:TTest[]; projectPath:string|null; designKey:string; openTab:(tab:TCenterTab)=>void;
    run:(test:TTest)=>void; selected:string; select:(id:string)=>void;
}) {
    const [saved,setSaved]=useState(new Map<string,Row>());
    const [query,filter]=useState('');
    const [errorsOnly,showErrors]=useState(false);
    const [error,setError]=useState('');
    const [hashes,setHashes]=useState<{design:string;scripts:Map<string,string>}>();
    useEffect(()=>{
        let active=true;
        const refresh=async()=>{
            if (!projectPath || !window.electronAPI?.listSavedRuns) return;
            try {
                const rows=await window.electronAPI.listSavedRuns(projectPath);
                const latest=new Map<string,Row>();
                for (const row of rows) if (row.testId && !row.error && !latest.has(row.testId)) latest.set(row.testId,row);
                if (active) setSaved(latest);
            } catch (err) {if (active) setError(String(err));}
        };
        void refresh();
        emitter.on('project_files_changed',refresh);
        return ()=>{active=false;emitter.off('project_files_changed',refresh);};
    },[projectPath]);
    useEffect(()=>{
        let active=true;
        void Promise.all([digest(designKey),Promise.all(tests.map(async t=>[t.id,await digest(t.script)] as const))])
            .then(([design,scripts])=>{if(active)setHashes({design,scripts:new Map(scripts)});});
        return ()=>{active=false;};
    },[designKey,tests]);
    const rows=tests.map(test=>{
        const disk=saved.get(test.id);
        const live=test.status!=='idle';
        const meta=live ? test.meta : disk?.meta;
        const status:keyof typeof labels=live ? test.status : meta?.status ?? (disk ? 'unknown' : 'idle');
        const stale=meta && hashes && (meta.designHash!==hashes.design || meta.scriptHash!==hashes.scripts.get(test.id));
        return {test,disk,meta,status,stale,live};
    });
    const visible=rows.filter(r=>r.test.name.toLowerCase().includes(query.trim().toLowerCase())
        && (!errorsOnly || r.status==='fail' || r.status==='error' || r.stale));
    const openSaved=async (row:Row)=>{
        try {
            const result=parseSavedRun(await window.electronAPI!.readSavedRun(row.path));
            openTab({id:'saved:'+row.path,kind:'saved-run',label:row.name+' · result',path:row.path,run:result});
        } catch(err) {setError(String(err));}
    };
    return <section aria-label="Test results" className="absolute inset-0 overflow-auto bg-[var(--canvas)] p-5 text-sm text-[var(--text)]">
        <div className="mx-auto max-w-6xl">
            <div className="flex flex-wrap items-center justify-between gap-3">
                <h2 className="text-lg font-semibold">Test results <span className="text-[var(--muted)]">· {tests.length}</span></h2>
                <div className="flex flex-wrap items-center gap-3 text-xs">
                    <span>{rows.filter(r=>r.status==='pass' && !r.stale).length} passed</span>
                    <span>{rows.filter(r=>['fail','error'].includes(r.status) && !r.stale).length} failed or errored</span>
                    <span>{rows.filter(r=>r.status==='idle').length} not run</span>
                    <span>{rows.filter(r=>r.stale).length} out of date</span>
                </div>
            </div>
            <p className="my-2 text-xs text-[var(--muted)]">One result per test. Rerunning replaces it. {projectPath ? 'Project summary in sim/meta.json' : 'Save the project to keep results.'}</p>
            <div className="my-4 flex flex-wrap items-center gap-4 text-xs">
                <input type="search" aria-label="Find a test" placeholder="Find a test…" value={query} onChange={e=>filter(e.target.value)}
                    className="rounded border border-border bg-[var(--surface)] px-2 py-1.5"/>
                <label><input type="checkbox" checked={errorsOnly} onChange={e=>showErrors(e.target.checked)}/> Failures, errors and outdated results</label>
            </div>
            {error && <p role="alert">{error}</p>}
            {!visible.length && <p>{tests.length ? 'No matching tests.' : 'Open Testbench to create a Python test.'}</p>}
            {!!visible.length && <table className="w-full whitespace-nowrap text-left text-xs">
                <thead className="text-[var(--muted)]"><tr>{['Test','Result','Duration','Clocks','Git commit','Last run',''].map(h=><th key={h} className="p-2 font-medium">{h}</th>)}</tr></thead>
                {visible.map(({test,disk,meta,status,stale,live})=>{
                    const date=meta?.startedAt ?? (live ? undefined : disk?.date);
                    const expanded=selected===test.id;
                    const toggle=()=>select(expanded?'':test.id);
                    return <tbody key={test.id} className="border-t border-border">
                        <tr className={expanded?'bg-cyan/10':'hover:bg-cyan/5'}>
                            <td className="p-2"><button title={test.name} className="max-w-60 truncate text-cyan" aria-expanded={expanded} onClick={toggle}>{expanded?'▾':'▸'} {test.name}</button></td>
                            <td className={`p-2 ${stale?'text-amber-500':colors[status]}`}>{stale?'Out of date':labels[status]}</td>
                            <td className="p-2 tabular-nums">{meta?duration(meta.durationMs):'—'}</td>
                            <td className="p-2 tabular-nums">{meta?.clocks ?? '—'}</td>
                            <td className="p-2 font-mono" title={meta?.gitHash ?? 'No Git revision available'}>{meta?.gitHash?.slice(0,8) ?? '—'}</td>
                            <td className="p-2" title={date}>{date ? new Date(date).toLocaleString(undefined,{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'}) : '—'}</td>
                            <td className="p-2 text-right"><button className="settings-button" disabled={status==='running'} onClick={()=>run(test)}>{status==='idle'?'Run':'Rerun'}</button></td>
                        </tr>
                        {expanded && <tr><td colSpan={7} className="whitespace-normal bg-[var(--surface)] p-4">
                            <div className="flex flex-wrap gap-2">
                                <button className="settings-button" onClick={()=>openTab({id:test.id,kind:'test',label:test.name+'.py',test})}>Edit test</button>
                                {live && !!test.plots?.length && <button className="settings-button" onClick={()=>openTab({id:'plot-'+test.id,kind:'plot',label:test.name+' · plots',plots:test.plots!,testName:test.name})}>Plots</button>}
                                {live && !!test.captures?.length && <button className="settings-button" onClick={()=>openTab({id:'capture-'+test.id,kind:'capture',label:test.name+' · captures',captures:test.captures!})}>Signals</button>}
                                {live && Object.entries(test.runFiles ?? {}).filter(([name])=>name.endsWith('.vcd')).map(([name,content])=><button key={name} className="settings-button" onClick={()=>openTab({id:'vcd:'+test.id+':'+name,kind:'vcd',label:test.name+' · '+name,content})}>Waveform · {name}</button>)}
                                {disk && (!live || (test.savedRunPath && !test.storageError && status!=='running')) && <button className="settings-button" onClick={()=>void openSaved(disk)}>{live?'Saved files':'Open result'}</button>}
                            </div>
                            {live && status!=='running' && !stale && !!test.captures?.length && test.runFiles?.['results.json'] &&
                                <CosimCheck key={meta?.startedAt ?? test.id} results={test.runFiles['results.json']} captures={test.captures}/>}
                            {stale && <p className="my-2">Script or graph changed since the last result ({labels[status]}).</p>}
                            {meta && <div className="mt-3 flex flex-wrap gap-x-6 gap-y-2 break-all font-mono">
                                {Object.entries(meta.metrics).map(([key,value])=><span key={key}>{key} = {JSON.stringify(value)}</span>)}
                                <span>Git HEAD · {meta.gitHash ?? 'Unavailable'}</span>
                            </div>}
                            {test.storageError && <p role="alert">{test.storageError}</p>}
                            {live && (test.errorMsg || test.console) && <pre className="mt-3 max-h-40 overflow-auto">{test.errorMsg ?? test.console}</pre>}
                        </td></tr>}
                    </tbody>;
                })}
            </table>}
            <p className="mt-4 text-xs text-[var(--muted)]">Pass means the script finished without error. Add assertions to check hardware behavior.</p>
        </div>
    </section>;
}
