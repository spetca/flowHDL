// Indices refer to sorted (file, line) pairs in a single instrumented export.
export type LineCoverage = {id:string; total:number; hits:number[]};

export function validCoverage(c:LineCoverage) {
    return !!c && typeof c.id==='string' && /^[a-f0-9]{64}$/.test(c.id)
        && Number.isSafeInteger(c.total) && c.total>=0 && Array.isArray(c.hits)
        && c.hits.every((n,i)=>Number.isSafeInteger(n) && n>=0 && n<c.total && (!i || n>c.hits[i-1]));
}

export function mergeCoverage(items:LineCoverage[]):LineCoverage|undefined {
    const first=items[0];
    if (!first || items.some(c=>c.id!==first.id || c.total!==first.total)) return;
    if (items.length===1) return first;
    const hits=new Set<number>();
    for(const c of items) for(const line of c.hits) hits.add(line);
    return {id:first.id,total:first.total,hits:[...hits].sort((a,b)=>a-b)};
}

export function formatCoverage({hits,total}:LineCoverage) {
    if (!total) return 'No instrumented lines';
    const pct=100*hits.length/total;
    const label=hits.length<total && pct>=99.95 ? '<100' : pct.toFixed(1);
    return label+'% ('+hits.length+'/'+total+')';
}
