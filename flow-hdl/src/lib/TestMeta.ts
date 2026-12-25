import {validCoverage} from './LineCoverage.ts';

export type TestMeta = {
    gitHash:string|null;
    durationMs:number;
    startedAt:string;
    clocks:number;
    status:'pass'|'fail'|'error';
    metrics:Record<string,unknown>;
    /** Only for a sweep. */
    cases?:{total:number;passed:number};
    scriptHash:string;
    designHash:string;
    captureHash?:string;
    cosim?:import('./Cosimulation.ts').Check;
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
    if (m.cases!==undefined && (!m.cases || ![m.cases.total,m.cases.passed].every(Number.isSafeInteger)
        || m.cases.passed<0 || m.cases.passed>m.cases.total)) return;
    const c=m.cosim;
    if (c?.lineCoverage!==undefined && (c.simulator!=='verilator' || !validCoverage(c.lineCoverage))) return;
    if (m.captureHash!==undefined && !hash(m.captureHash)) return;
    if (c && (!hash(c.captureHash) || !['icarus','verilator','questa'].includes(c.simulator)
        || !['match','mismatch','error'].includes(c.status) || typeof c.detail!=='string'
        || !Number.isFinite(Date.parse(c.checkedAt)) || ![c.samples,c.checked,c.total].every(Number.isSafeInteger)
        || c.checked<0 || c.checked>c.total || c.total<1 || c.samples<0)) return;
    return m;
}
export function duration(ms:number) {
    return ms<1000 ? ms+' ms' : (ms/1000).toFixed(2)+' s';
}
