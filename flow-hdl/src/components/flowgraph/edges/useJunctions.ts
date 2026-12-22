import {useLayoutEffect,useState} from 'react';
import {useStoreApi} from 'reactflow';
import {forkPoint,sameRow,simplifyWirePoints,type Point} from '../../../lib/WireRouting.ts';

type Placement = {dots:Point[]; badge?:Point & {width:number}};
type Branch = {points:Point[]; update:(placement:Placement)=>void};
const canvases = new WeakMap<object,Map<string,Set<Branch>>>();
const queued = new Set<Set<Branch>>();

// React Flow measures each edge separately. Collect final handle coordinates
// for one output port and resolve its junctions once per batch of changes.
function refresh(group:Set<Branch>) {
    if (queued.has(group)) return;
    queued.add(group);
    queueMicrotask(()=>{
        queued.delete(group);
        // All branches carry the same signal. Put one value on the longest
        // horizontal run that does not cross a junction or a bend.
        const placements = new Map<Branch,Placement>();
        let best: Placement | undefined;
        let bestScore = 0;
        for (const branch of group) {
            const dots = new Map<string,Point>();
            for (const other of group) {
                if (branch===other) continue;
                const p=forkPoint(branch.points,other.points);
                if (p) dots.set(p.x+','+p.y,p);
            }
            const placement: Placement = {dots:[...dots.values()]};
            placements.set(branch,placement);
            const points = simplifyWirePoints(branch.points);
            for (let i=1; i<points.length; i++) {
                const a=points[i-1], b=points[i];
                if (!sameRow(a,b)) continue;
                const left=Math.min(a.x,b.x), right=Math.max(a.x,b.x);
                const cuts=placement.dots.filter(p=>sameRow(p,a) && p.x>left && p.x<right).map(p=>p.x);
                let start=left;
                for (const end of [...cuts.sort((x,y)=>x-y),right]) {
                    const width=end-start;
                    // A shared value belongs on the source side of the fork.
                    // Prefer that row over a similar run between adjacent inputs.
                    const score = width + (group.size > 1 && width >= 90 && sameRow(a,points[0]) ? 60 : 0);
                    if (score > bestScore) {
                        bestScore=score;
                        if (best) best.badge=undefined;
                        placement.badge={x:(start+end)/2,y:a.y,width};
                        best=placement;
                    }
                    start=end;
                }
            }
        }
        for (const [branch,placement] of placements) {
            if (!best) {
                const points=branch.points;
                const a=points[0], b=points[points.length-1];
                placement.badge={x:(a.x+b.x)/2,y:(a.y+b.y)/2,width:120};
                best=placement;
            }
            branch.update(placement);
        }
    });
}

export function useJunctions(source:string,handle:string|null|undefined,points:Point[]) {
    const canvas=useStoreApi().getState;
    const [placement,update]=useState<Placement>({dots:[]});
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
    return placement;
}
