import assert from 'node:assert/strict';
import {test,afterEach} from 'node:test';
import {describeUsage,fitLimits,readLimits} from '../flow-hdl/src/lib/ComputeLimits.ts';
import {parseSweep,sweepCheck,sweepColumns,sweepPlot,sweepStatus,visibleRows} from '../flow-hdl/src/lib/Sweep.ts';
import {validatePlot} from '../flow-hdl/src/lib/NativePlots.ts';
import {parseTestMeta} from '../flow-hdl/src/lib/TestMeta.ts';
import {executeTest} from '../flow-hdl/src/lib/TestExecution.ts';
import {Stopped,TestQueue} from '../flow-hdl/src/lib/TestQueue.ts';

const row=(index,values,status='pass',more={})=>({index,values,status,metrics:{error:index/10},clocks:4,durationMs:5,captureHash:'x',...more});
const sweep=rows=>({names:['shift','mode'],values:[[-1,2,10],['a','b']],total:6,rows});
const rows=[row(0,[-1,'a']),row(1,[-1,'b'],'fail'),row(2,[2,'a']),row(3,[2,'b']),row(4,[10,'a']),row(5,[10,'b'],'error')];

test('cases filter by exact values or text and sort numbers as numbers',()=>{
    const columns=sweepColumns(['shift','mode'],rows);
    assert.deepEqual(columns.map(c=>[c.label,c.numeric]),[['shift',true],['mode',false],['error',true]]);
    const show=(query,more={})=>visibleRows(rows,columns,{query,issues:false,...more}).map(r=>r.index);
    assert.deepEqual(show('shift=2'),[2,3]);
    assert.deepEqual(show('shift=-1 mode=b'),[1]);
    assert.deepEqual(show('',{issues:true}),[1,5]);
    assert.deepEqual(show('',{sort:{key:'p:shift',descending:true}}),[4,5,2,3,0,1]);
    assert.deepEqual(rows.map(r=>r.index),[0,1,2,3,4,5]);
    const chart=validatePlot(sweepPlot(rows,columns[0],columns[2],'Cases'));
    assert.deepEqual(chart.series.map(s=>[s.label,s.x.length]),[['Passed',4],['Not passed',2]]);
});

test('one comparison describes the whole sweep',()=>{
    const match={status:'match',samples:4,checked:1,total:1,outputs:2};
    const all=rows.map(r=>({...r,rtl:match}));
    const check=sweepCheck({...sweep(all),simulator:'icarus'},'h',false);
    assert.deepEqual([check.status,check.checked,check.total,check.samples],['match',6,6,24]);
    all[3]={...all[3],rtl:{...match,status:'mismatch',mismatch:{capture:'run-1',port:'y',sample:3,actual:'1',expected:'2'}}};
    const failed=sweepCheck({...sweep(all),simulator:'icarus'},'h',false);
    assert.equal(failed.status,'mismatch');
    assert.match(failed.detail,/shift=2, mode=b · run-1 · y at sample 3 · model 2, RTL 1/);
    // A case without a recording must not count as matched.
    const partial=sweepCheck({...sweep([...rows.slice(0,5).map(r=>({...r,rtl:match})),rows[5]]),simulator:'icarus'},'h',false);
    assert.deepEqual([partial.checked,partial.total],[5,6]);
    assert.equal(sweepCheck(sweep(rows),'h',false),undefined);
    assert.equal(sweepStatus(rows),'fail');
    assert.equal(sweepStatus([rows[0],rows[5]]),'error');
});

test('saved results and limits are checked',()=>{
    assert.equal(parseSweep(undefined),undefined);
    assert.equal(parseSweep(sweep(rows)).rows.length,6);
    for (const bad of [{},sweep([row(0,[1])]),sweep([row(0,[1,'a'],'maybe')]),{...sweep(rows),total:2}]) assert.throws(()=>parseSweep(bad));
    const hash='0'.repeat(64);
    const meta={scriptHash:hash,designHash:hash,gitHash:null,durationMs:1,clocks:1,startedAt:new Date().toISOString(),status:'pass',metrics:{}};
    assert.ok(parseTestMeta({...meta,cases:{total:3,passed:2}}));
    assert.equal(parseTestMeta({...meta,cases:{total:3,passed:4}}),undefined);
    assert.deepEqual(readLimits({workers:3,memoryMiB:-1,timeSeconds:'5',other:1}),{workers:3});
    assert.deepEqual(fitLimits({workers:16,memoryMiB:512},4,8192),{workers:4,memoryMiB:512});
    const usage={workers:8,running:6,memoryMiB:3174,memoryLimitMiB:16384,queued:42,waitingFor:'memory',cores:10,installedMiB:32768,automaticWorkers:8};
    assert.equal(describeUsage(usage),'6 of 8 workers, 3.1 of 16 GB, 42 queued · Waiting for memory');
});

globalThis.window ??= {};
const realFetch=globalThis.fetch;
afterEach(()=>{globalThis.fetch=realFetch;});
/** A backend whose answer to each poll is given in order. */
function backend(polls) {
    const calls=[];
    let id=0;
    globalThis.fetch=async(url,options)=>{
        const path=String(url).split('/api/scripts/')[1], body=options?.body && JSON.parse(options.body);
        calls.push([path,body]);
        const usage={workers:1};
        if (path==='jobs') return Response.json({id:'job'+(++id)});
        if (path==='jobs/poll') {
            const next=polls.shift();
            if (next instanceof Error) throw next;
            return Response.json({jobs:typeof next==='function' ? next(body.seen,calls) : next,usage});
        }
        return Response.json(path==='limits' ? usage : {success:true});
    };
    return calls;
}

test('the queue client collects every row and survives a failed request',async()=>{
    const calls=backend([Error('offline'),{job1:{state:'running',finished:2,rows:['a','b']}},{job1:{state:'done',finished:4,rows:['c']}},
        seen=>{assert.deepEqual(seen,{job1:3});return {job1:{state:'done',finished:4,rows:['d']}};}]);
    const found=[];
    await new TestQueue().run('t',{kind:'sweep',payload:{},plan:{}},()=>undefined,status=>found.push(...status.rows));
    assert.deepEqual(found,['a','b','c','d']);
    assert.equal(calls[0][0],'limits');
    assert.deepEqual(calls.at(-1),['jobs/forget',{ids:['job1']}]);
});

test('stop ends the jobs of a test and refuses its next ones until a new run begins',async()=>{
    const queue=new TestQueue();
    const answer=(seen,calls)=>Object.fromEntries(Object.keys(seen).map(id=>[id,{state:calls.some(c=>c[0]==='jobs/cancel' && c[1].ids.includes(id)) ? 'stopped' : 'running'}]));
    const calls=backend(Array(20).fill(answer));
    const running=queue.run('t',{kind:'script',payload:{}},()=>assert.fail('A stopped job has no result'));
    setTimeout(()=>void queue.stop(['t']),50);
    await assert.rejects(running,Stopped);
    const before=calls.filter(c=>c[0]==='jobs').length;
    await assert.rejects(queue.run('t',{kind:'rtl',payload:{}},()=>{}),Stopped);
    assert.equal(calls.filter(c=>c[0]==='jobs').length,before);
    queue.begin('t');
    backend([{job1:{state:'done'}}]);
    assert.equal(await queue.run('t',{kind:'script',payload:{}},()=>7),7);
});

test('stop reaches a job whose submission has no answer yet',async()=>{
    for (const owners of [undefined,['t']]) {
        const queue=new TestQueue();
        const calls=backend([]);
        const answer=globalThis.fetch;
        let release;
        const held=new Promise(resolve=>{release=resolve;});
        globalThis.fetch=async(url,options)=>{
            const response=await answer(url,options);
            if (String(url).endsWith('/jobs')) await held;
            return response;
        };
        queue.begin('t');
        const running=queue.run('t',{kind:'script',payload:{}},()=>assert.fail('A stopped job has no result'));
        while (!calls.some(c=>c[0]==='jobs')) await new Promise(resolve=>setTimeout(resolve,1));
        await queue.stop(owners);
        queue.begin('t'); // A new run must not revive the old one.
        release();
        await assert.rejects(running,Stopped);
        assert.deepEqual(calls.slice(-2),[['jobs/cancel',{ids:['job1']}],['jobs/forget',{ids:['job1']}]]);
        await queue.stop();
        await assert.rejects(queue.run('t',{kind:'script',payload:{}},()=>{}),Stopped);
    }
});

test('a stopped rerun keeps nothing of the run before it',async()=>{
    const hash='0'.repeat(64);
    const before={id:'t',name:'translate',script:'pass',quiet:false,status:'pass',clocks:4,errorMsg:null,metadata:{},plots:[],console:'old',
        captures:[{}],runFiles:{},savedRunPath:'old',meta:{captureHash:hash,cosim:{status:'match',checked:6,total:6,captureHash:hash}}};
    const partial=sweep(rows.slice(0,2));
    const after=await executeTest(before,null,'{}',async()=>({stopped:true,pass:false,sweep:partial}),{owner:'t',simulator:'icarus'},()=>true);
    assert.deepEqual(after,{id:'t',name:'translate',script:'pass',quiet:false,status:'stopped',clocks:null,errorMsg:null,metadata:null,plots:null,sweep:partial});
});

test('a restarted backend fails the run instead of waiting forever',async()=>{
    backend([{job1:{state:'lost'}}]);
    await assert.rejects(new TestQueue().run('t',{kind:'script',payload:{}},()=>{}),/restarted/);
});
