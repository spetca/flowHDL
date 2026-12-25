import {useEffect,useLayoutEffect,useRef,useState} from 'react';
import type {TTest} from '../../types/TTest.ts';
import type {Simulator} from '../../lib/Cosimulation.ts';
import type {SweepResult} from '../../lib/Sweep.ts';
import {cosimulate} from '../../lib/Cosimulation.ts';
import {storeTestRun} from '../../lib/StoreTestRun.ts';
import {testQueue,Stopped,type JobStatus} from '../../lib/TestQueue.ts';

/** Where one test is now. `sweep` holds the cases that have finished so far. */
export type Progress = JobStatus & {rtl:boolean;sweep?:SweepResult};
type Run = (test:TTest,options:{summary:boolean;simulator?:Simulator;coverage?:boolean})=>Promise<TTest|undefined>;
const LOG_LIMIT=65536;

/** Start every test of the list at once. The backend queue decides how many run side by side. */
export function useTestSuite(tests:TTest[],project:string|null,design:string,
    update:React.Dispatch<React.SetStateAction<TTest[]>>, authorize:()=>Promise<boolean>, run:Run) {
    const [active,setActive]=useState<{total:number;finished:number}>();
    const [progress,setProgress]=useState<Record<string,Progress>>({});
    const [logs,setLogs]=useState<Record<string,string>>({});
    const [error,setError]=useState('');
    const mounted=useRef(true);
    useLayoutEffect(()=>{
        mounted.current=true;
        return ()=>{mounted.current=false;};
    },[]);
    const locked=useRef(false);
    const stop=useRef(false);
    const [stopping,setStopping]=useState(false);
    const current=useRef({tests,project,design});
    current.current={tests,project,design};
    // Results for another graph or project would be discarded, so do not finish computing them.
    useEffect(()=>()=>{
        if(!mounted.current || current.current.project!==project || current.current.design!==design) {
            stop.current=true;
            void testQueue.stop().catch(()=>{});
        }
    },[project,design]);

    const report=(id:string,rtl:boolean)=>(status:JobStatus,sweep?:SweepResult)=>
        setProgress(all=>({...all,[id]:{...status,rtl,sweep:sweep && {...sweep}}}));
    const clear=(id:string)=>setProgress(({[id]:_ended,...others})=>others);

    async function execute(list:TTest[],simulator?:Simulator,reuse=false,index?:number,collect=true) {
        if(locked.current || !list.length || tests.some(t=>t.status==='running')) return;
        locked.current=true;
        stop.current=false;
        setError('');
        setActive({total:list.length,finished:0});
        for(const item of list) testQueue.begin(item.id);
        const changed='Run stopped because the project, graph or test changed.';

        async function one(item:TTest) {
            const valid=()=>mounted.current && current.current.project===project && current.current.design===design &&
                current.current.tests.some(t=>t.id===item.id && t.script===item.script);
            const log=(text:string)=>setLogs(all=>({...all,[item.id]:((all[item.id] ?? '')+text).slice(-LOG_LIMIT)}));
            if(stop.current) return;
            const test=reuse ? item : await run(item,{summary:true,simulator,coverage:collect});
            if(!test || test.status==='stopped' || !simulator) return;
            // The queue replays the cases of a sweep together with the cases.
            if(test.sweep) {
                log('\n── '+test.name+' ──\n'+(test.meta?.cosim ? 'Flow comparison · '+test.meta.cosim.status+' · '+test.meta.cosim.detail : 'No capture to replay.')+'\n');
                return;
            }
            if(!valid()) throw Error(changed);
            log('\n── '+test.name+' ──\n');
            const json=test.runFiles?.['results.json'];
            if(!test.meta?.captureHash || !json || !test.captures?.length) {
                log('No capture to replay.\n');
                return;
            }
            const cosim=await cosimulate(test.id,json,simulator,test.meta.captureHash,log,index,collect,report(test.id,true));
            log('\nFlow comparison · '+cosim.status+' · '+cosim.detail+'\n');
            if(!valid()) throw Error(changed);
            const meta={...test.meta,cosim};
            const files={...test.runFiles,'manifest.json':JSON.stringify({...JSON.parse(test.runFiles!['manifest.json']),meta})};
            const storage=project ? await storeTestRun(project,test,files) : {};
            if(valid()) update(items=>items.map(t=>t.id===test.id && t.meta?.startedAt===meta.startedAt
                ? {...t,...storage,meta,runFiles:files} : t));
        }
        try {
            if(!reuse && !await authorize()) return;
            if(simulator) setLogs({});
            await Promise.all(list.map(async item=>{
                try {await one(item);}
                catch(e) {if(!(e instanceof Stopped)) setError(String(e));}
                finally {
                    clear(item.id);
                    setActive(state=>state && {...state,finished:state.finished+1});
                }
            }));
        } catch(e) {setError(String(e));}
        finally {locked.current=false;setActive(undefined);setStopping(false);}
    }
    const output=tests.map(test=>logs[test.id] ?? '').join('');
    return {active,progress,report,clear,execute,output,error,locked,stopping,
        /** End everything that runs or waits. Finished results stay. */
        cancel:()=>{
            stop.current=true;
            setStopping(true);
            void testQueue.stop(locked.current ? tests.map(test=>test.id) : undefined).catch(e=>setError(String(e)))
                .finally(()=>{if(!locked.current) setStopping(false);});
        }};
}
