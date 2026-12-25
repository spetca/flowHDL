import {captureHash,sameRun} from './Cosimulation.ts';
import {designDigest, digest} from './RtlTrace.ts';
import type {TestMeta} from './TestMeta.ts';
import {storeTestRun} from './StoreTestRun.ts';
import type {TTest} from "../types/TTest.ts"
import type {TTestResult} from "../hooks/simulation/SimulationHooks.ts"
import type {JobStatus} from './TestQueue.ts';
import {sweepCheck,type SweepCase,type SweepResult} from './Sweep.ts';

export type RunOptions = {
    owner:string; case?:SweepCase;
    /** Also replay each case of a sweep. A single test is replayed from its recording afterwards. */
    simulator?:import('./Cosimulation.ts').Simulator; coverage?:boolean;
    update?:(status:JobStatus,sweep?:SweepResult)=>void;
};
export type RunTest = (script:string,options:RunOptions)=>Promise<TTestResult>;

export async function executeTest(test:TTest, projectPath:string|null, currentDesignKey:string,
    runTest:RunTest, options:RunOptions, current:()=>boolean):Promise<TTest|undefined> {
    const git=projectPath ? window.electronAPI?.projectGitHash?.(projectPath).catch(()=>null) : null;
    const startedAt=new Date().toISOString();
    const start=performance.now();
    const result = await runTest(test.script, options);
    // Nothing of an earlier run may describe this one. Its files stay on disk.
    if (result.stopped) return current() ? {id:test.id,name:test.name,script:test.script,quiet:test.quiet,status:'stopped',
        clocks:null,errorMsg:null,metadata:null,plots:null,sweep:result.sweep} : undefined;
    const durationMs=Math.round(performance.now()-start);
    const status=result.pass ? "pass" : result.failureKind==="assertion" ? "fail" : "error";
    const meta:TestMeta={startedAt,durationMs,status,clocks:result.clocks ?? 0,
        metrics:result.metadata ?? {},gitHash:await git ?? null,scriptHash:await digest(test.script),designHash:await designDigest(currentDesignKey)};
    if (result.sweep) meta.cases={total:result.sweep.total,passed:result.sweep.rows.filter(row=>row.status==='pass').length};
    if (result.runFiles) {
        const files=result.runFiles;
        if(result.captures?.length) meta.captureHash=await captureHash(files['results.json']);
        if(result.sweep?.rows.some(row=>row.captureHash)) {
            meta.captureHash=await digest(JSON.stringify(result.sweep.rows.map(row=>row.captureHash)));
            const check=sweepCheck(result.sweep,meta.captureHash,options.simulator==='verilator' && !!options.coverage);
            if(check) meta.cosim=check;
        }
        if(!meta.cosim && sameRun(test.meta,meta)) meta.cosim=test.meta?.cosim;
        files['manifest.json']=JSON.stringify({...JSON.parse(files['manifest.json']),meta,test:{id:test.id,name:test.name}});
    }
    if (!current()) return
    const {savedRunPath,storageError} = projectPath && result.runFiles
        ? await storeTestRun(projectPath,test,result.runFiles) : {savedRunPath:undefined,storageError:undefined};
    if (!current()) return
    const plots = result.plots ?? null;
    return {
        ...test,
        status, meta,
        failureKind: result.failureKind,
        clocks: result.clocks ?? null,
        errorMsg: result.error ?? null,
        metadata: result.metadata ?? null,
        plots,
        console: result.console,
        captures: result.captures,
        sweep: result.sweep,
        runFiles: result.runFiles,
        savedRunPath,
        storageError,
    };
}
