import {useLayoutEffect,useState} from 'react';
import {useStoreApi} from 'reactflow';
import {forkPoint,type Point} from '../../../lib/WireRouting.ts';

type Branch = {points:Point[]; update:(points:Point[])=>void};
const canvases = new WeakMap<object,Map<string,Set<Branch>>>();
const queued = new Set<Set<Branch>>();

// React Flow measures each edge separately. Collect final handle coordinates
// for one output port and resolve its junctions once per batch of changes.
function refresh(group:Set<Branch>) {
    if (queued.has(group)) return;
    queued.add(group);
    queueMicrotask(()=>{
        queued.delete(group);
        for (const branch of group) {
            const dots = new Map<string,Point>();
            for (const other of group) {
                if (branch===other) continue;
                const p=forkPoint(branch.points,other.points);
                if (p) dots.set(p.x+','+p.y,p);
            }
            branch.update([...dots.values()]);
        }
    });
}

export function useJunctions(source:string,handle:string|null|undefined,points:Point[]) {
    const canvas=useStoreApi().getState;
    const [dots,update]=useState<Point[]>([]);
    useLayoutEffect(()=>{
        const key=JSON.stringify([source,handle]);
        const nets=canvases.get(canvas) ?? new Map<string,Set<Branch>>();
        canvases.set(canvas,nets);
        const group=nets.get(key) ?? new Set<Branch>();
        nets.set(key,group);
        const branch={points,update};
        group.add(branch);
        refresh(group);
        return ()=>{
            group.delete(branch);
            if (!group.size) nets.delete(key);
            else refresh(group);
        };
    },[canvas,source,handle,points]);
    return dots;
}
