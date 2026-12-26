import {scriptOutcome} from '../../lib/ScriptOutcome.ts';
import SweepTable from './SweepTable.tsx';
import {UsageLine,WorkerSelect,useUsage} from './WorkerControls.tsx';
import type {SweepResult,SweepRow} from '../../lib/Sweep.ts';
import {ChevronDown, ChevronRight, ListFilter, Play} from 'lucide-react';
import {useEffect,useState} from 'react';
import type {TTest} from '../../types/TTest.ts';
import type {TCenterTab} from '../../types/TCenterTab.ts';
import type {ElectronAPI} from '../../types/electron';
import CoverageReport from './CoverageReport.tsx';
import {mergeCoverage,formatCoverage} from '../../lib/LineCoverage.ts';
import {duration} from '../../lib/TestMeta.ts';
import {designDigest, digest} from '../../lib/RtlTrace.ts';
import {parseSavedRun,type SavedRun} from '../../lib/SavedRun.ts';
import {emitter} from '../../events/Emitter.ts';
import {SimulatorSelect,SimulatorOutput,useSimulator} from './CosimCheck.tsx';
import type {Progress,useTestSuite} from './useTestSuite.ts';
import {sameBuild,simulators} from '../../lib/Cosimulation.ts';

type Row=Awaited<ReturnType<ElectronAPI['listSavedRuns']>>[number];
const labels={idle:'Not run',running:'Running',pass:'Pass',fail:'Fail',error:'Error',stopped:'Stopped',unknown:'Unknown'};
const colors={idle:'',running:'text-cyan',pass:'text-[var(--wave)]',fail:'test-failure',error:'test-failure',stopped:'text-[var(--muted)]',unknown:''};

/** Where a test is now, for example "Running · 3.20 s · clock 812 of 5000". */
function describeProgress(progress:Progress|undefined) {
    if(!progress || progress.state==='queued') return progress?.restarted ? 'Queued again to run alone, to stay within the memory limit' : 'Queued';
    const at=progress.total!==undefined ? progress.finished+' of '+progress.total+' cases'
        : progress.clock ? 'clock '+progress.clock+' of '+progress.clocks : '';
    return [progress.rtl ? 'Checking RTL' : 'Running',duration(progress.elapsedMs),at].filter(Boolean).join(' · ');
}

export default function TestResults({tests,projectPath,designKey,openTab,suite,selected,select,openCase,stopCase,opening}:{
    openCase:(test:TTest,sweep:SweepResult,row:SweepRow)=>void; stopCase:()=>void; opening?:{test:string;index:number};
    tests:TTest[]; projectPath:string|null; designKey:string; openTab:(tab:TCenterTab)=>void;
    suite:ReturnType<typeof useTestSuite>; selected:string; select:(id:string)=>void;
}) {
    const tools=useSimulator();
    const [collect,setCollect]=useState(()=>localStorage.getItem('flow.verilator.coverage')!=='off');
    const {usage}=useUsage();
    const busy=!!suite.active || !!opening || tests.some(test=>test.status==='running');
    const [saved,setSaved]=useState(new Map<string,Row>());
    const [showReport,setShowReport]=useState(false);
    const [filters,setFilters]=useState(false);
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
        setHashes(undefined);
        void Promise.all([designDigest(designKey),Promise.all(tests.map(async t=>[t.id,await digest(t.script)] as const))])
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
        const current=!!check && !stale && !!hashes && check.captureHash===meta?.captureHash &&
            (check.status==='error' || sameBuild(check,tools.tools));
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
    const passed=rows.filter(r=>r.status==='pass' && !r.stale).length;
    const failed=rows.filter(r=>!r.stale && ['fail','error'].includes(r.status)).length;
    const matchedCount=rows.filter(r=>r.matched).length;
    const rtlFailures=rows.filter(r=>r.current && r.check?.status!=='match' && !suite.progress[r.test.id]?.rtl).length;
    const staleCount=rows.filter(r=>r.stale).length;
    const activeFilters=!!query || errorsOnly;
    return <section aria-label="Test results" className="absolute inset-0 overflow-auto bg-[var(--canvas)] p-5 text-sm text-[var(--text)]">
        <div className="mx-auto max-w-6xl">
            <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-xs">
                <h2 className="text-lg font-semibold">Test results <span className="text-[var(--muted)]">({tests.length})</span></h2>
                {passed>0 && <span className="text-[var(--wave)]">{passed} passed</span>}
                {failed>0 && <span className="test-failure">{failed} failed</span>}
                {rtlFailures>0 && <span className="test-failure">{rtlFailures} RTL {rtlFailures===1?'issue':'issues'}</span>}
                {matchedCount>0 && <span>{matchedCount} RTL matched</span>}
                {staleCount>0 && <span className="text-amber-500">{staleCount} out of date</span>}
                {coverage ? <button className="ml-auto flex items-center gap-1 text-cyan" aria-expanded={showReport}
                    aria-controls="coverage-report" onClick={()=>setShowReport(!showReport)} title="Combined coverage report">
                    {showReport ? <ChevronDown size={14}/> : <ChevronRight size={14}/>}
                    Coverage report · {formatCoverage(coverage,true)}
                </button> : measured.length>0 && <span className="ml-auto text-amber-500">Coverage spans different builds</span>}
            </div>
            {coverage && showReport && <CoverageReport coverage={coverage} total={rows.length}
                tests={rows.filter(r=>r.current && r.check?.lineCoverage).map(r=>r.test.name)}/>}
            <div className="my-3 flex flex-wrap items-center gap-3 text-xs">
                {busy ? <div className="flex min-w-0 flex-1 flex-wrap items-center gap-3" role="status">
                    {suite.active && suite.active.total>1 && <span className="text-cyan">{suite.active.finished} of {suite.active.total} tests finished</span>}
                    {opening && <span className="text-cyan">Opening a case of {tests.find(test=>test.id===opening.test)?.name}</span>}
                    <UsageLine usage={usage}/>
                    <button className="settings-button ml-auto shrink-0" disabled={suite.stopping} onClick={suite.cancel}>
                        {suite.stopping ? 'Stopping…' : 'Stop'}
                    </button>
                </div> : <>
                    <div className="flex flex-wrap items-center gap-2">
                        <button disabled={busy || !tests.length} className="settings-button flex items-center gap-2 text-cyan"
                            onClick={()=>void suite.execute(queue)}><Play size={13}/>Run all</button>
                        <button disabled={busy || !tests.length || !tools.ready} className="settings-button"
                            onClick={()=>void suite.execute(queue,tools.simulator,false,undefined,collect)}>Run all with co-simulation</button>
                    </div>
                    <div className="flex flex-wrap items-center gap-3">
                        <SimulatorSelect state={tools} busy={busy}/>
                        {tools.simulator==='verilator' && <label className="flex items-center gap-2" title="Collect RTL line coverage">
                            <input type="checkbox" checked={collect} disabled={busy} aria-label="Collect RTL line coverage"
                                onChange={e=>{
                                    setCollect(e.target.checked);
                                    localStorage.setItem('flow.verilator.coverage',e.target.checked?'on':'off');
                                }}/>
                            Coverage
                        </label>}
                    </div>
                </>}
                <WorkerSelect usage={usage}/>
                <button className="ml-auto flex items-center gap-1 text-[var(--muted)] hover:text-cyan" aria-expanded={filters}
                    onClick={()=>setFilters(!filters)}><ListFilter size={15}/>{activeFilters ? 'Filtered' : 'Filter'}</button>
            </div>
            {tools.hint && <div className="mb-2 text-xs">{tools.hint} <button className="text-cyan" onClick={tools.refresh}>Refresh tools</button></div>}
            {suite.error && <p role="alert">{suite.error}</p>}
            {filters && <div className="my-4 flex flex-wrap items-center gap-4 text-xs">
                <input type="search" aria-label="Find a test" placeholder="Find a test…" value={query} onChange={e=>filter(e.target.value)}
                    className="rounded border border-border bg-[var(--surface)] px-2 py-1.5"/>
                <label><input type="checkbox" checked={errorsOnly} onChange={e=>showErrors(e.target.checked)}/> Issues only</label>
                {activeFilters && <button className="text-cyan" onClick={()=>{filter('');showErrors(false);}}>Clear filters</button>}
            </div>}
            {error && <p role="alert">{error}</p>}
            {!visible.length && <p>{tests.length ? 'No matching tests.' : 'Open Testbench to create a Python test.'}</p>}
            {!!visible.length && <div className="result-table overflow-x-auto"><table className="w-full whitespace-nowrap text-left text-xs">
                <thead className="text-[var(--muted)]"><tr>{['Test','Model','Duration','Clocks','RTL co-simulation','Last run','Actions'].map(h=><th key={h} className="p-2 font-medium">{h}</th>)}</tr></thead>
                {visible.map(({test,disk,meta,status,stale,live,check,current,matched})=>{
                    const progress=suite.progress[test.id];
                    const checking=!!progress?.rtl;
                    const reuse=!!(live && hashes && !stale && meta?.captureHash && test.captures?.length && test.runFiles);
                    const canReplay=reuse || !live || stale || !!test.sweep || status==='stopped';
                    const failure=!stale && (status==='fail' || status==='error')
                        ? meta?.cases ? 'Sweep failed' : scriptOutcome(status).label : undefined;
                    const rtlFailure=!checking && current && !!check && check.status!=='match';
                    const rtlColor=checking ? 'text-cyan' : rtlFailure ? 'test-failure'
                        : !check || (matched && failure) ? 'text-[var(--muted)]'
                        : matched ? 'text-[var(--wave)]' : 'text-amber-500';
                    const result=checking ? describeProgress(progress) : !check ? (live && meta && !stale && !meta.captureHash ? 'No capture' : 'Not run')
                        : !current ? 'Out of date' : matched ? (failure ? 'Matches model' : '✓ Matched · Current')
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
                    const sweep=live ? test.sweep ?? (progress?.sweep && progress.sweep.total<=5000 ? progress.sweep : undefined) : run?.sweep;
                    const message=live ? test.errorMsg || test.console : run?.error || run?.console;
                    const reason=expanded && failure && !meta?.cases
                        ? (live ? test.errorMsg : run?.error)?.trim().split('\n').at(-1)?.replace(/^AssertionError:?\s*/, '')
                        : undefined;
                    const toggle=()=>select(expanded?'':test.id);
                    return <tbody key={test.id} className="border-t border-border">
                        <tr className={expanded?'bg-cyan/10':'hover:bg-cyan/5'}>
                            <td className="p-2"><button title={test.name} className="max-w-60 truncate text-cyan" aria-expanded={expanded} onClick={toggle}>{expanded?'▾':'▸'} {test.name}</button></td>
                            <td className={`p-2 ${stale?'text-amber-500':colors[status]}`}>{stale?'Out of date':status==='running'?describeProgress(progress):labels[status]}
                                {meta?.cases && !stale && <span className="text-[var(--muted)]"> · {meta.cases.passed} of {meta.cases.total} cases</span>}
                                {progress?.possiblyStuck && <div className="text-amber-500">Possibly stuck. The clock has not moved for a minute.</div>}</td>
                            <td className="p-2 tabular-nums">{meta?duration(meta.durationMs):'—'}</td>
                            <td className="p-2 tabular-nums">{meta?.clocks ?? '—'}</td>
                            <td className="p-2" aria-label="RTL comparison">
                                <div className={rtlColor}>{result}</div>
                                {check && !checking && <span className="text-[var(--muted)]" title={check.detail}>
                                    {simulators[check.simulator]}
                                    {current && check.lineCoverage && check.lineCoverage.total>0 && ' · '+formatCoverage(check.lineCoverage,true)}
                                </span>}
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
                            {(failure || rtlFailure) && <div className="test-failure-note mb-3 px-3 py-2" role="status">
                                {failure && <div className="test-failure">{failure}{reason && ' · '+reason}</div>}
                                {rtlFailure && <div className="test-failure">{check.status==='mismatch'?'RTL mismatch':'RTL error'} · {check.detail}</div>}
                                {matched && <div>The Verilog and model produced the same outputs.</div>}
                            </div>}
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
                                {current && check.simulator==='verilator' && check.coverageEnabled!==false &&
                                    <div>RTL line coverage · {check.lineCoverage ? formatCoverage(check.lineCoverage) : 'Unavailable'}</div>}
                                <span className="text-[var(--muted)]">{new Date(check.checkedAt).toLocaleString()} · </span>
                                {matched?'Graph, testbench and RTL build unchanged. ':!current && !stale && check.status==='match'
                                    ? 'Previous match. Recheck RTL to verify this build. ':''}
                                {simulators[check.simulator]}{!rtlFailure && ' · '+check.detail}
                            </div>}
                            {sweep && <SweepTable sweep={sweep} name={test.name} opening={opening?.test===test.id ? opening.index : undefined}
                                disabled={stale ? 'The script or graph has changed. Rerun the sweep to open its cases.' : undefined}
                                open={row=>openCase(test,sweep,row)} stop={stopCase}
                                plot={plots=>openTab({id:'plot-'+test.id,kind:'plot',label:test.name+' · cases',plots,testName:test.name})}/>}
                            {reuse && test.captures!.length>1 && <div className="mt-3 flex flex-wrap gap-2">
                                {test.captures!.map((c,i)=><button key={c.id} className="settings-button" disabled={busy || !tools.ready}
                                    onClick={()=>void suite.execute([test],tools.simulator,true,i,collect)}>Check {c.id}</button>)}
                            </div>}
                            {stale && <p className="my-2">Script or graph changed since the last result ({labels[status]}).</p>}
                            {meta && <div className="mt-3 flex flex-wrap gap-x-6 gap-y-2 break-all font-mono">
                                {Object.entries(meta.metrics).map(([key,value])=><span key={key}>{key} = {JSON.stringify(value)}</span>)}
                                {date && <span>Last run · {new Date(date).toLocaleString()}</span>}
                                <span>{duration(meta.durationMs)} · {meta.clocks} clocks</span>
                                {meta.gitHash && <span>Git HEAD · {meta.gitHash}</span>}
                            </div>}
                            {test.storageError && <p role="alert">{test.storageError}</p>}
                            {message && (failure
                                ? <details className="mt-3"><summary className="cursor-pointer text-cyan">Test output</summary>
                                    <pre className="mt-2 max-h-40 overflow-auto">{message}</pre></details>
                                : <pre className="mt-3 max-h-40 overflow-auto">{message}</pre>)}
                        </td></tr>}
                    </tbody>;
                })}
            </table></div>}
            {suite.output && <SimulatorOutput text={suite.output}/>}
        </div>
    </section>;
}
