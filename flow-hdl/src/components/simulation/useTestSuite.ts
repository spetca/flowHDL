import {useLayoutEffect,useRef,useState} from 'react';
import type {TTest} from '../../types/TTest.ts';
import type {Simulator} from '../../lib/Cosimulation.ts';
import {cosimulate} from '../../lib/Cosimulation.ts';
import {storeTestRun} from '../../lib/StoreTestRun.ts';

export function useTestSuite(tests:TTest[],project:string|null,design:string,
    update:React.Dispatch<React.SetStateAction<TTest[]>>, run:(test:TTest,summary:boolean)=>Promise<TTest|undefined>) {
    const [activity,setActivity]=useState<{id:string;label:string;rtl:boolean}>();
    const [output,setOutput]=useState('');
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

    async function execute(list:TTest[],simulator?:Simulator,reuse=false,index?:number,collect=true) {
        if(locked.current || !list.length || tests.some(t=>t.status==='running')) return;
        locked.current=true;
        stop.current=false;
        setError('');
        if(simulator) setOutput('');
        const log=(text:string)=>setOutput(prev=>(prev+text).slice(-65536));
        try {
            for (const [i,item] of list.entries()) {
                const valid=()=>mounted.current && current.current.project===project && current.current.design===design &&
                    current.current.tests.some(t=>t.id===item.id && t.script===item.script);
                if(stop.current) break;
                if(!valid()) throw Error('Run stopped because the project, graph or test changed.');
                const label=(i+1)+' / '+list.length+' · '+item.name;
                setActivity({id:item.id,label,rtl:reuse});
                const test=reuse ? item : await run(item,true);
                if(!test) break;
                if(!simulator) continue;
                if(!valid()) throw Error('Run stopped because the project, graph or test changed.');
                const json=test.runFiles?.['results.json'];
                if(!test.meta?.captureHash || !json || !test.captures?.length) {
                    log('\n'+test.name+' · No capture to replay.\n');
                    continue;
                }
                setActivity({id:test.id,label,rtl:true});
                log('\n── '+test.name+' ──\n');
                const cosim=await cosimulate(json,simulator,test.meta.captureHash,log,index,collect);
                log('\nFlow comparison · '+cosim.status+' · '+cosim.detail+'\n');
                if(!valid()) throw Error('The design changed during co-simulation. Run again.');
                const meta={...test.meta,cosim};
                const files={...test.runFiles,'manifest.json':JSON.stringify({...JSON.parse(test.runFiles!['manifest.json']),meta})};
                const storage=project ? await storeTestRun(project,test,files) : {};
                if(valid()) update(items=>items.map(t=>t.id===test.id && t.meta?.startedAt===meta.startedAt
                    ? {...t,...storage,meta,runFiles:files} : t));
            }
        } catch(e) {setError(String(e));}
        finally {locked.current=false;setActivity(undefined);setStopping(false);}
    }
    return {activity,execute,output,error,locked,stopping,cancel:()=>{stop.current=true;setStopping(true);},
        progress:activity && (activity.rtl?'Co-simulating ':'Running ')+activity.label};
}
