import {useEffect,useState} from 'react';
import type {TTest} from '../../types/TTest.ts';
import type {TCenterTab} from '../../types/TCenterTab.ts';
import type {ElectronAPI} from '../../types/electron';
import CoverageReport from './CoverageReport.tsx';
import {mergeCoverage,formatCoverage} from '../../lib/LineCoverage.ts';
import {duration} from '../../lib/TestMeta.ts';
import {digest} from '../../lib/RtlTrace.ts';
import {parseSavedRun,type SavedRun} from '../../lib/SavedRun.ts';
import {emitter} from '../../events/Emitter.ts';
import {SimulatorSelect,SimulatorOutput,useSimulator} from './CosimCheck.tsx';
import type {useTestSuite} from './useTestSuite.ts';
import {simulators} from '../../lib/Cosimulation.ts';

type Row=Awaited<ReturnType<ElectronAPI['listSavedRuns']>>[number];
const labels={idle:'Not run',running:'Running',pass:'Pass',fail:'Fail',error:'Error',unknown:'Unknown'};
const colors={idle:'',running:'text-cyan',pass:'text-[var(--wave)]',fail:'text-red-400',error:'text-amber-500',unknown:''};

export default function TestResults({tests,projectPath,designKey,openTab,suite,selected,select}:{
    tests:TTest[]; projectPath:string|null; designKey:string; openTab:(tab:TCenterTab)=>void;
    suite:ReturnType<typeof useTestSuite>; selected:string; select:(id:string)=>void;
}) {
    const tools=useSimulator();
    const [collect,setCollect]=useState(()=>localStorage.getItem('flow.verilator.coverage')!=='off');
    const busy=!!suite.activity || tests.some(test=>test.status==='running');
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
        const stale=!!meta && !!hashes && (meta.designHash!==hashes.design || meta.scriptHash!==hashes.scripts.get(test.id));
        const check=meta?.cosim;
        const current=!!check && !stale && !!hashes && check.captureHash===meta?.captureHash;
        const matched=current && check.status==='match' && check.checked===check.total;
        return {test,disk,meta,status,stale,live,check,current,matched};
    });
    const measured=rows.flatMap(r=>r.current && r.check?.lineCoverage ? [r.check.lineCoverage] : []);
    const coverage=mergeCoverage(measured);
    const visible=rows.filter(r=>r.test.name.toLowerCase().includes(query.trim().toLowerCase())
        && (!errorsOnly || r.status==='fail' || r.status==='error' || r.stale || (r.check && !r.matched)));
    // Fetch only the expanded test. Saved captures stay read-only and never
    // become replay inputs just because a row was opened.
    const selectedPath=rows.find(r=>!r.live && r.test.id===selected)?.disk?.path;
    const [loaded,setLoaded]=useState<{path:string;run?:SavedRun;error?:string}>();
    useEffect(()=>{
        let active=true;
        setLoaded(undefined);
        if(!selectedPath) return;
        window.electronAPI!.readSavedRun(selectedPath).then(files=>{
            if(active) setLoaded({path:selectedPath,run:parseSavedRun(files)});
        }).catch(err=>{if(active) setLoaded({path:selectedPath,error:String(err)});});
        return ()=>{active=false;};
    },[selectedPath]);
    const queue=rows.map(({test,meta})=>({...test,meta}));
    return <section aria-label="Test results"  className="absolute inset-0 overflow-auto bg-[var(--canvas)] p-5 text-sm text-[var(--text)]">
        <div className="mx-auto max-w-6xl">
            <div className="flex flex-wrap items-center justify-between gap-3">
                <h2 className="text-lg font-semibold">Test results <span className="text-[var(--muted)]">· {tests.length}</span></h2>
                <div className="flex flex-wrap items-center gap-3 text-xs">
                    <span>{rows.filter(r=>r.status==='pass' && !r.stale).length} passed</span>
                    <span>{rows.filter(r=>['fail','error'].includes(r.status) && !r.stale).length} failed or errored</span>
                    <span>{rows.filter(r=>r.status==='idle').length} not run</span>
                    <span>{rows.filter(r=>r.matched).length} RTL matched</span>
                    {(measured.length>0 || (tools.simulator==='verilator' && collect)) &&
                        <span title="Verilator counts instrumented lines in the generated Verilog. Each line counts once across current tests.">
                            RTL line coverage · {coverage ? formatCoverage(coverage)+' · '+measured.length+'/'+rows.length+' tests'
                                : measured.length ? 'Different builds' : 'No data'}
                        </span>}
                    <span>{rows.filter(r=>r.stale).length} out of date</span>
                </div>
            </div>
            <p className="my-2 text-xs text-[var(--muted)]">One result per test. Rerunning replaces it. {projectPath ? 'Project summary in sim/meta.json' : 'Save the project to keep results.'}</p>
            <div className="my-3 flex flex-wrap items-center gap-2 text-xs">
                <button disabled={busy || !tests.length} className="settings-button" onClick={()=>void suite.execute(queue)}>Run all</button>
                <button disabled={busy || !tests.length || !tools.ready} className="settings-button text-cyan"
                    onClick={()=>void suite.execute(queue,tools.simulator,false,undefined,collect)}>Run all with co-simulation</button>
                <SimulatorSelect state={tools} busy={busy}/>
                {tools.simulator==='verilator' && <label className="flex items-center gap-2" title="Instrument generated Verilog on the next RTL check">
                    <input type="checkbox" checked={collect} disabled={busy} aria-label="Collect RTL line coverage"
                        onChange={e=>{
                            setCollect(e.target.checked);
                            localStorage.setItem('flow.verilator.coverage',e.target.checked?'on':'off');
                        }}/>
                    Collect RTL line coverage
                </label>}
                {suite.activity && <><span role="status">{suite.progress}</span>
                    <button className="settings-button" onClick={suite.cancel}>Stop after test</button></>}
            </div>
            {coverage && <CoverageReport coverage={coverage} tests={rows.filter(r=>r.current && r.check?.lineCoverage).map(r=>r.test.name)}/>}
            {tools.hint && <div className="mb-2 text-xs">{tools.hint} <button className="text-cyan" onClick={tools.refresh}>Refresh tools</button></div>}
            {suite.error && <p role="alert">{suite.error}</p>}
            <div className="my-4 flex flex-wrap items-center gap-4 text-xs">
                <input type="search" aria-label="Find a test" placeholder="Find a test…" value={query} onChange={e=>filter(e.target.value)}
                    className="rounded border border-border bg-[var(--surface)] px-2 py-1.5"/>
                <label><input type="checkbox" checked={errorsOnly} onChange={e=>showErrors(e.target.checked)}/> Failures, errors and outdated results</label>
            </div>
            {error && <p role="alert">{error}</p>}
            {!visible.length && <p>{tests.length ? 'No matching tests.' : 'Open Testbench to create a Python test.'}</p>}
            {!!visible.length && <table className="w-full whitespace-nowrap text-left text-xs">
                <thead className="text-[var(--muted)]"><tr>{['Test','Model','Duration','Clocks','RTL co-simulation','Last run','Actions'].map(h=><th key={h} className="p-2 font-medium">{h}</th>)}</tr></thead>
                {visible.map(({test,disk,meta,status,stale,live,check,current,matched})=>{
                    const checking=suite.activity?.id===test.id && suite.activity.rtl;
                    const reuse=!!(live && hashes && !stale && meta?.captureHash && test.captures?.length && test.runFiles);
                    const canReplay=reuse || !live || stale;
                    const result=checking ? 'Running…' : !check ? (live && meta && !stale && !meta.captureHash ? 'No capture' : 'Not run')
                        : !current ? 'Out of date' : matched ? '✓ Matched · Current'
                        : check.status==='match' ? check.checked+' / '+check.total+' checked'
                        : check.status==='mismatch' ? 'Mismatch' : 'Error';
                    const date=meta?.startedAt ?? (live ? undefined : disk?.date);
                    const expanded=selected===test.id;
                    const stored=expanded && !live && disk && disk.path===loaded?.path ? loaded : undefined;
                    const run=stored?.run;
                    const plots=live ? test.plots : run?.plots;
                    const captures=live ? test.captures : run?.captures;
                    const waveforms=live ? Object.entries(test.runFiles ?? {}).filter(([name])=>name.endsWith('.vcd'))
                        .map(([name,content])=>({name,content})) : run?.waveforms;
                    const message=live ? test.errorMsg || test.console : run?.error || run?.console;
                    const toggle=()=>select(expanded?'':test.id);
                    return <tbody key={test.id} className="border-t border-border">
                        <tr className={expanded?'bg-cyan/10':'hover:bg-cyan/5'}>
                            <td className="p-2"><button title={test.name} className="max-w-60 truncate text-cyan" aria-expanded={expanded} onClick={toggle}>{expanded?'▾':'▸'} {test.name}</button></td>
                            <td className={`p-2 ${stale?'text-amber-500':colors[status]}`}>{stale?'Out of date':labels[status]}</td>
                            <td className="p-2 tabular-nums">{meta?duration(meta.durationMs):'—'}</td>
                            <td className="p-2 tabular-nums">{meta?.clocks ?? '—'}</td>
                            <td className="p-2" aria-label="RTL comparison">
                                <div className={checking?'text-cyan':matched?'text-emerald-400':!check?'text-[var(--muted)]':current && check.status!=='match'?'text-red-400':'text-amber-500'}>{result}</div>
                                {check && !checking && <div className="text-[var(--muted)]" title={check.detail}>
                                    {simulators[check.simulator]} · {new Date(check.checkedAt).toLocaleString(undefined,{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'})}
                                </div>}
                                {current && !checking && check?.simulator==='verilator' && check.coverageEnabled!==false &&
                                    <div>RTL lines · {check.lineCoverage ? formatCoverage(check.lineCoverage) : 'Unavailable'}</div>}
                            </td>
                            <td className="p-2" title={date}>{date ? new Date(date).toLocaleString(undefined,{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'}) : '—'}
                                {meta?.gitHash && <div className="font-mono text-[var(--muted)]" title={meta.gitHash}>{meta.gitHash.slice(0,8)}</div>}
                            </td>
                            <td className="p-2">
                                <button className="settings-button" disabled={busy} onClick={()=>void suite.execute([{...test,meta}])}>{status==='idle'?'Run':'Rerun'}</button>
                                <button className="settings-button ml-2" disabled={busy || !tools.ready || !canReplay}
                                    title={reuse?'Replay all captures with '+simulators[tools.simulator]:'Run Python first, then replay the captures'}
                                    onClick={()=>void suite.execute([{...test,meta}],tools.simulator,reuse,undefined,collect)}>
                                    {reuse ? matched ? 'Recheck RTL':'Check RTL' : 'Run + RTL'}
                                </button>
                            </td>
                        </tr>
                        {expanded && <tr><td colSpan={7} className="whitespace-normal bg-[var(--surface)] p-4">
                            <div className="flex flex-wrap gap-2">
                                <button className="settings-button" onClick={()=>openTab({id:test.id,kind:'test',label:test.name+'.py',test})}>Edit test</button>
                                {!!plots?.length && <button className="settings-button" onClick={()=>openTab({id:'plot-'+test.id,kind:'plot',label:test.name+' · plots',plots,testName:test.name})}>Plots</button>}
                                {!!captures?.length && <button className="settings-button" onClick={()=>openTab({id:'capture-'+test.id,kind:'capture',label:test.name+' · captures',captures})}>Signals</button>}
                                {waveforms?.map(({name,content})=><button key={name} className="settings-button" onClick={()=>openTab({id:'vcd:'+test.id+':'+name,kind:'vcd',label:test.name+' · '+name,content})}>Waveform · {name}</button>)}
                                {!live && disk && !stored && <span role="status">Loading result…</span>}
                                {stored?.error && <span role="alert">{stored.error}</span>}
                                {run && disk && <button className="settings-button" onClick={()=>openTab({
                                    id:'saved:'+disk.path,kind:'saved-run',label:disk.name+' · result',path:disk.path,run
                                })}>Saved files</button>}
                                {live && test.savedRunPath && !test.storageError && status!=='running' && <button className="settings-button"
                                    onClick={async()=>{
                                        const path=test.savedRunPath!;
                                        try {
                                            const files=await window.electronAPI!.readSavedRun(path);
                                            openTab({id:'saved:'+path,kind:'saved-run',label:test.name+' · result',path,run:parseSavedRun(files)});
                                        } catch(err) {setError(String(err));}
                                    }}>Saved files</button>}
                            </div>
                            {check && <div className="mt-3 whitespace-normal">
                                {matched?'Graph, testbench and captured values unchanged since co-simulation. ':''}
                                {simulators[check.simulator]} · {check.detail}
                            </div>}
                            {reuse && test.captures!.length>1 && <div className="mt-3 flex flex-wrap gap-2">
                                {test.captures!.map((c,i)=><button key={c.id} className="settings-button" disabled={busy || !tools.ready}
                                    onClick={()=>void suite.execute([test],tools.simulator,true,i,collect)}>Check {c.id}</button>)}
                            </div>}
                            {stale && <p className="my-2">Script or graph changed since the last result ({labels[status]}).</p>}
                            {meta && <div className="mt-3 flex flex-wrap gap-x-6 gap-y-2 break-all font-mono">
                                {Object.entries(meta.metrics).map(([key,value])=><span key={key}>{key} = {JSON.stringify(value)}</span>)}
                                <span>Git HEAD · {meta.gitHash ?? 'Unavailable'}</span>
                            </div>}
                            {test.storageError && <p role="alert">{test.storageError}</p>}
                            {message && <pre className="mt-3 max-h-40 overflow-auto">{message}</pre>}
                        </td></tr>}
                    </tbody>;
                })}
            </table>}
            {suite.output && <SimulatorOutput text={suite.output}/>}
            <p className="mt-4 text-xs text-[var(--muted)]">Pass means the script finished without error. Add assertions to check hardware behavior.</p>
        </div>
    </section>;
}
