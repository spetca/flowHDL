export type Point = {x:number; y:number};
export const snapBend = (point: Point, spacing = 10): Point => {
    const grid = Number.isFinite(spacing) && spacing > 0 ? spacing : 10;
    return {x:Math.round(point.x/grid)*grid,y:Math.round(point.y/grid)*grid};
};

// React Flow measures handles in screen pixels. After zooming, nominally
// aligned ports may differ by a fraction of a graph unit.
export const sameRow = (a:Point,b:Point) => Math.abs(a.y-b.y)<1;

export function simplifyWirePoints(points: Point[]) {
    const clean: Point[] = [];
    for (const point of points) {
        const previous = clean.at(-1);
        if (previous?.x === point.x && previous.y === point.y) continue;
        const before = clean.at(-2);
        if (before && previous) {
            const a = {x:previous.x-before.x,y:previous.y-before.y};
            const b = {x:point.x-previous.x,y:point.y-previous.y};
            // Remove same-direction collinear waypoints, but preserve reversals.
            if (a.x*b.y === a.y*b.x && a.x*b.x+a.y*b.y > 0) clean.pop();
        }
        clean.push(point);
    }
    return clean;
}

/** Round only right-angle corners; short segments cannot overshoot their neighbors. */
export function roundedOrthogonalPath(points: Point[], radius = 8, junctions:Point[]=[]): string {
    const clean = simplifyWirePoints(points);
    if (!clean.length) return '';
    let path = `M ${clean[0].x} ${clean[0].y}`;
    for (let index=1; index<clean.length; index++) {
        const point=clean[index], previous=clean[index-1], next=clean[index+1];
        if (!next) {path += ` L ${point.x} ${point.y}`; continue;}
        const incoming={x:point.x-previous.x,y:point.y-previous.y};
        const outgoing={x:next.x-point.x,y:next.y-point.y};
        const turn=incoming.x*outgoing.x+incoming.y*outgoing.y === 0;
        const distance=turn && !junctions.some(p=>p.x===point.x && p.y===point.y) ? Math.min(Math.max(0,radius),Math.hypot(incoming.x,incoming.y)/2,Math.hypot(outgoing.x,outgoing.y)/2) : 0;
        if (!distance) {path += ` L ${point.x} ${point.y}`; continue;}
        const entry={x:point.x-Math.sign(incoming.x)*distance,y:point.y-Math.sign(incoming.y)*distance};
        const exit={x:point.x+Math.sign(outgoing.x)*distance,y:point.y+Math.sign(outgoing.y)*distance};
        path += ` L ${entry.x} ${entry.y} Q ${point.x} ${point.y} ${exit.x} ${exit.y}`;
    }
    return path;
}

/** An explicit orthogonal dogleg through the draggable waypoint. */
export function manualWirePoints(source: Point, target: Point, bend: Point) {
    const approach = target.x - 20;
    const points = [source, {x:bend.x,y:source.y}, bend,
        {x:approach,y:bend.y}, {x:approach,y:target.y}, target];
    return points;
}

export function manualWirePath(source: Point, target: Point, bend: Point): string {
    return roundedOrthogonalPath(manualWirePoints(source,target,bend));
}

// Discard a precomputed route when either terminal has moved. React Flow
// reports the outside of the handle, a few pixels from the block boundary.
export function exampleWirePath(route:unknown, source:Point, target:Point):Point[] | null {
    if (!Array.isArray(route) || route.length < 2 || !route.every(p=>Number.isFinite(p?.x) && Number.isFinite(p?.y))) return null;
    const matches = (a:Point,b:Point) => Math.abs(a.x-b.x)<=6 && Math.abs(a.y-b.y)<1;
    if (!matches(route[0],source) || !matches(route.at(-1),target)) return null;
    return [source,...route.slice(1,-1),target];
}

export function wireLabel(points:Point[]):Point {
    let longest = -1, x = 0, y = 0;
    for (let i=1;i<points.length;i++) {
        const a=points[i-1], b=points[i];
        const length = Math.abs(a.x-b.x);
        if (length>longest) {longest=length; x=(a.x+b.x)/2; y=(a.y+b.y)/2;}
    }
    return {x,y};
}

/** Follow only the shared prefix. A later crossing is not a branch. */
export function forkPoint(a:Point[],b:Point[]):Point | null {
    if (!a.length || !b.length || a[0].x!==b[0].x || a[0].y!==b[0].y) return null;
    let p=a[0], i=1, j=1;
    while(i<a.length && j<b.length) {
        const u=a[i], v=b[j];
        const du=Math.abs(u.x-p.x)+Math.abs(u.y-p.y);
        const dv=Math.abs(v.x-p.x)+Math.abs(v.y-p.y);
        if (!du) {i++; continue;}
        if (!dv) {j++; continue;}
        if (Math.sign(u.x-p.x)!==Math.sign(v.x-p.x) || Math.sign(u.y-p.y)!==Math.sign(v.y-p.y))
            return p===a[0] ? null : p;
        p=du<dv ? u : v;
        if (du<=dv) i++;
        if (dv<=du) j++;
    }
    return null;
}

export function defaultWirePoints(source:Point,target:Point):Point[] {
    if (target.x-source.x>=40) {
        if (sameRow(source,target)) return [source,target];
        const x=(source.x+target.x)/2;
        return [source,{x,y:source.y},{x,y:target.y},target];
    }
    const y= Math.abs(source.y-target.y)<40 ? Math.min(source.y,target.y)-50 : (source.y+target.y)/2;
    return [source,{x:source.x+20,y:source.y},{x:source.x+20,y},
        {x:target.x-20,y},{x:target.x-20,y:target.y},target];
}
