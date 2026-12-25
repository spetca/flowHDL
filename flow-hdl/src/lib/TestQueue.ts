import {API_BASE} from './ApiBase.ts';
import {fitLimits,readLimits,type ComputeLimits,type Usage} from './ComputeLimits.ts';
import type {SweepPlan,SweepRow} from './Sweep.ts';
import type {LineCoverage} from './LineCoverage.ts';
import type {Build,Simulator} from './Cosimulation.ts';

type State='queued'|'running'|'done'|'stopped'|'lost';
export type JobStatus = {
    state:State; elapsedMs:number; possiblyStuck:boolean;
    clock?:number|null; clocks?:number|null; restarted?:boolean;
    log?:string; logPosition?:number;
    total?:number; finished?:number; running?:number; rows?:SweepRow[]; build?:Build|null; lineCoverage?:LineCoverage|null;
};
export type JobRequest = {kind:'script'|'rtl';payload:object}
    | {kind:'sweep';payload:object;plan:SweepPlan;simulator?:Simulator;coverage?:boolean};
type Watched = {owner:string;position:number;update?:(status:JobStatus)=>void;done:(state:'done'|'stopped')=>void;fail:(error:Error)=>void};

const POLL_MS=250;
const ATTEMPTS=20;

/** Thrown when the user stops a run. It is not a failure of the test. */
export class Stopped extends Error {
    constructor() {super('Stopped');}
}

/** Tests, sweeps and RTL checks in the backend's queue. One request at a time polls all of them. */
export class TestQueue {
    private watched=new Map<string,Watched>();
    private stopped=new Set<string>();
    private owners=new Set<string>();
    private runs=new Set<{owner:string;stopped:boolean}>();
    private polling=false;
    private saved:ComputeLimits={};
    private session?:number|'auto';
    private limitsFor?:string;
    private loading?:Promise<void>;
    private listeners=new Set<(usage:Usage)=>void>();
    usage?:Usage;

    private async request<T>(path:string,body?:unknown):Promise<T> {
        const response=await fetch(API_BASE+'/api/scripts/'+path,body===undefined ? {cache:'no-store'} : {
            method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
        const result=await response.json();
        if (!response.ok) throw Error(result.error ?? 'Flow HTTP '+response.status);
        return result;
    }

    subscribe(listener:(usage:Usage)=>void) {
        this.listeners.add(listener);
        return ()=>{this.listeners.delete(listener);};
    }
    private report(usage:Usage) {
        this.usage=usage;
        for (const listener of this.listeners) listener(usage);
    }

    /** The choice in effect: that of this session, or the saved one. */
    get workers():number|'auto' {return this.session ?? this.saved.workers ?? 'auto';}
    /** Change the number of workers until Flow closes, without changing Settings. */
    async setSessionWorkers(workers:number|'auto') {
        this.session=workers;
        await this.sendLimits();
    }
    async setLimits(limits:ComputeLimits) {
        this.saved=limits;
        await this.sendLimits();
    }
    private async loadLimits() {
        const preferences=await window.electronAPI?.getPreferences();
        const {cores,installedMiB}=await this.request<Usage>('limits');
        this.saved=fitLimits(readLimits(preferences?.testLimits),cores,installedMiB);
        await this.sendLimits();
    }
    /** Send the limits once to each backend process. */
    async ready() {
        if (this.limitsFor===API_BASE) return;
        this.loading ??= this.loadLimits().finally(()=>{this.loading=undefined;});
        await this.loading;
    }
    private async sendLimits() {
        const base=API_BASE;
        const workers=this.workers;
        this.report(await this.request<Usage>('limits',{...this.saved,workers:workers==='auto' ? undefined : workers}));
        this.limitsFor=base;
    }

    /** Begin a run of one test. A stop before it applies to the earlier run only. */
    begin(owner:string) {
        this.owners.add(owner);
        this.stopped.delete(owner);
    }

    /** Run one job. Resolve when it is done, and throw Stopped when the user stopped its owner. */
    async run<T>(owner:string,job:JobRequest,read:(id:string)=>Promise<T>|T,update?:(status:JobStatus)=>void):Promise<T> {
        if (this.stopped.has(owner)) throw new Stopped();
        // A stop applies from here on, also while a request is on its way and has no job ID yet.
        const run={owner,stopped:false};
        this.runs.add(run);
        try {
            await this.ready();
            if (run.stopped) throw new Stopped();
            const {id}=await this.request<{id:string}>('jobs',job);
            return await this.follow(id,run,read,update);
        } finally {this.runs.delete(run);}
    }
    private async follow<T>(id:string,run:{owner:string;stopped:boolean},read:(id:string)=>Promise<T>|T,update?:(status:JobStatus)=>void) {
        try {
            if (run.stopped) {
                await this.cancel([id]);
                throw new Stopped();
            }
            const state=await new Promise<'done'|'stopped'>((done,fail)=>{
                this.watched.set(id,{owner:run.owner,position:0,update,done,fail});
                void this.poll();
            });
            if (state==='stopped') throw new Stopped();
            return await read(id);
        } finally {
            this.watched.delete(id);
            void this.request('jobs/forget',{ids:[id]}).catch(()=>{});
        }
    }

    /** The complete result file of a test or an RTL check. */
    async result(id:string) {
        const response=await fetch(API_BASE+'/api/scripts/jobs/'+id+'/result',{cache:'no-store'});
        return {status:response.status,ok:response.ok,body:await response.json()};
    }

    /** End the jobs of some tests, or of all tests, together with their simulators. */
    stop(owners?:string[]) {
        const jobs=[...this.watched].filter(([,job])=>!owners || owners.includes(job.owner));
        for (const owner of owners ?? this.owners) this.stopped.add(owner);
        for (const run of this.runs) if (!owners || owners.includes(run.owner)) run.stopped=true;
        return this.cancel(jobs.map(([id])=>id));
    }
    private async cancel(ids:string[]) {
        if (ids.length) await this.request('jobs/cancel',{ids});
    }

    private async poll() {
        if (this.polling) return;
        this.polling=true;
        let failures=0;
        try {
            while (this.watched.size) {
                const seen=Object.fromEntries([...this.watched].map(([id,job])=>[id,job.position]));
                let answer:{jobs:Record<string,JobStatus>;usage:Usage};
                try {
                    answer=await this.request('jobs/poll',{seen});
                    failures=0;
                } catch (error) {
                    if (++failures<ATTEMPTS) {await pause();continue;}
                    const jobs=[...this.watched.values()];
                    this.watched.clear();
                    for (const job of jobs) job.fail(Error('Lost the connection to the Flow backend. '+String(error)));
                    return;
                }
                this.report(answer.usage);
                let more=false;
                for (const [id,status] of Object.entries(answer.jobs)) {
                    const job=this.watched.get(id);
                    if (!job) continue;
                    if (status.state==='lost') {
                        this.watched.delete(id);
                        job.fail(Error('The Flow backend restarted during this run. Run it again.'));
                        continue;
                    }
                    if (status.logPosition!==undefined) {more ||= !!status.log;job.position=status.logPosition;}
                    if (status.rows) job.position+=status.rows.length;
                    job.update?.(status);
                    // A finished job may still have log text or rows that did not fit in one answer.
                    const complete=status.rows ? job.position>=status.finished! : !status.log;
                    if (!complete) more=true;
                    else if (status.state==='done' || status.state==='stopped') {
                        this.watched.delete(id);
                        job.done(status.state);
                    }
                }
                if (this.watched.size && !more) await pause();
            }
        } finally {
            this.polling=false;
            if (this.watched.size) void this.poll();
        }
    }
}
const pause=()=>new Promise(resolve=>setTimeout(resolve,POLL_MS));

export const testQueue=new TestQueue();
