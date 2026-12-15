export type TestMeta = {
    gitHash:string|null;
    durationMs:number;
    startedAt:string;
    clocks:number;
    status:'pass'|'fail'|'error';
    metrics:Record<string,unknown>;
    scriptHash:string;
    designHash:string;
};

export function parseTestMeta(value:unknown):TestMeta|undefined {
    if (!value || typeof value !== 'object') return;
    const m = value as TestMeta;
    const hash = (s:unknown) => typeof s==='string' && /^[a-f0-9]{64}$/.test(s);
    if (!hash(m.scriptHash) || !hash(m.designHash) ||
        !(m.gitHash===null || typeof m.gitHash==='string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(m.gitHash)) ||
        !Number.isFinite(m.durationMs) || m.durationMs<0 || !Number.isSafeInteger(m.clocks) || m.clocks<0 ||
        typeof m.startedAt!=='string' || !Number.isFinite(Date.parse(m.startedAt)) ||
        !['pass','fail','error'].includes(m.status) || !m.metrics || typeof m.metrics!=='object' || Array.isArray(m.metrics)) return;
    return m;
}
export function duration(ms:number) {
    return ms<1000 ? ms+' ms' : (ms/1000).toFixed(2)+' s';
}
