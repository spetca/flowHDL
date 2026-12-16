// Indices refer to sorted (file, line) pairs in a single instrumented export.
export type LineCoverage = {id:string; total:number; hits:number[]; files?:{name:string;lines:number[]}[]};

export function validCoverage(c:LineCoverage) {
    return !!c && typeof c.id==='string' && /^[a-f0-9]{64}$/.test(c.id)
        && Number.isSafeInteger(c.total) && c.total>=0 && Array.isArray(c.hits)
        && (c.files===undefined || (Array.isArray(c.files) && c.files.every(f=>f && typeof f.name==='string'
            && Array.isArray(f.lines) && f.lines.every((n,i)=>Number.isSafeInteger(n) && n>0 && (!i || n>f.lines[i-1])))
            && c.files.reduce((sum,f)=>sum+f.lines.length,0)===c.total))
        && c.hits.every((n,i)=>Number.isSafeInteger(n) && n>=0 && n<c.total && (!i || n>c.hits[i-1]));
}

export function mergeCoverage(items:LineCoverage[]):LineCoverage|undefined {
    const first=items[0];
    if (!first || items.some(c=>c.id!==first.id || c.total!==first.total)) return;
    if (items.length===1) return first;
    const hits=new Set<number>();
    for(const c of items) for(const line of c.hits) hits.add(line);
    return {...(items.find(c=>c.files) ?? first),hits:[...hits].sort((a,b)=>a-b)};
}

export function formatCoverage({hits,total}:LineCoverage,compact=false) {
    if (!total) return 'No instrumented lines';
    const pct=100*hits.length/total;
    const label=hits.length<total && pct>=99.95 ? '<100' : pct.toFixed(1);
    return label+'%'+(compact ? '' : ' ('+hits.length+'/'+total+')');
}

export function coverageByFile(coverage:LineCoverage) {
    const hits=new Set(coverage.hits);
    let offset=0;
    return coverage.files?.map(({name,lines})=>{
        const missed=lines.filter((_,i)=>!hits.has(offset+i));
        offset+=lines.length;
        return {name,covered:lines.length-missed.length,total:lines.length,missed};
    });
}

export function lineRanges(lines:number[]) {
    const ranges:string[]=[];
    for(let i=0;i<lines.length;i++) {
        const start=lines[i];
        while(lines[i+1]===lines[i]+1) i++;
        ranges.push(start===lines[i] ? String(start) : start+'–'+lines[i]);
    }
    return ranges.join(', ');
}
