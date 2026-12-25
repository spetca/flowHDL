/** Compute limits belong to this computer. They stay in the app's preferences and out of projects. */
export type ComputeLimits = {workers?:number; memoryMiB?:number; timeSeconds?:number; questaRuns?:number};

/** The queue's view: what it uses now and what this computer has. */
export type Usage = {
    workers:number; running:number; memoryMiB:number; memoryLimitMiB:number; queued:number;
    waitingFor:'memory'|'questa'|null; cores:number; installedMiB:number; automaticWorkers:number;
};

/** Keep valid entries only. Another version of Flow, or a hand edit, may have written the preferences. */
export function readLimits(value:unknown):ComputeLimits {
    const source=value && typeof value==='object' ? value as Record<string,unknown> : {};
    const keys=['workers','memoryMiB','timeSeconds','questaRuns'] as const;
    return Object.fromEntries(keys.flatMap(key=>Number.isSafeInteger(source[key]) && Number(source[key])>0 ? [[key,source[key]]] : []));
}

/** Saved limits must not exceed a computer that has lost cores or memory since, such as a virtual machine. */
export function fitLimits(limits:ComputeLimits,cores:number,installedMiB:number):ComputeLimits {
    return {...limits,...(limits.workers ? {workers:Math.min(limits.workers,cores)} : {}),
        ...(limits.memoryMiB ? {memoryMiB:Math.min(limits.memoryMiB,installedMiB)} : {})};
}

export function gibibytes(mib:number) {
    const value=mib/1024;
    return value>=10 ? value.toFixed(0) : value.toFixed(1).replace(/\.0$/,'');
}

export function describeUsage(usage:Usage) {
    const reason=usage.queued && usage.running<usage.workers
        ? usage.waitingFor==='memory' ? ' · Waiting for memory' : usage.waitingFor==='questa' ? ' · Waiting for a QuestaSim run' : '' : '';
    return usage.running+' of '+usage.workers+' workers, '+gibibytes(usage.memoryMiB)+' of '+gibibytes(usage.memoryLimitMiB)+' GB, '
        +usage.queued+' queued'+reason;
}
