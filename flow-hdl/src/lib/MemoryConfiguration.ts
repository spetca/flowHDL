import type {IPort} from '../interfaces/IPort.ts';
import type {TParam} from '../types/TBlockProps.ts';
import {signalDescriptorFromLegacyPort} from './SignalType.ts';

export const isRAM = (kind: string): boolean =>
    ['ram', 'simpleDualRAM', 'dualRAM', 'trueDualRAM'].includes(kind);

export const ramDepth = (params: TParam[]): number => {
    const depth = Number(params.find(p => p.id === 'depth')?.value ?? 0);
    return depth || String(params.find(p => p.id === 'words')?.value ?? '0,0,0,0').split(',').length;
};

export const ramDepthParameter = (value = 4): TParam => ({
    id: 'depth', name: 'Depth (words)', value,
    description: 'Storage capacity. Address width is ceil(log2(depth)), at least 1 bit. Remaining initial words are zero-filled.',
});

/** Addresses and controls are constraints, never inherited from a connected wire. */
export const ramInputRole = (kind: string, index: number): 'address' | 'data' | 'enable' => {
    if (index === 0 || (kind !== 'ram' && index === 2)) return 'address';
    if (index === 1 || (kind === 'trueDualRAM' && index === 3)) return 'data';
    return 'enable';
};

export const ramInputPorts = (kind: string, params: TParam[], ports: IPort[]): IPort[] =>
    ports.map((port, index) => {
        const role = ramInputRole(kind, index);
        if (role === 'data') return port;
        const next: IPort = {...port, widthValue: role === 'enable' ? 1 : Math.max(1, Math.ceil(Math.log2(ramDepth(params)))),
            signed: false, dataType: 'int', fractionBits: 0, parallelization: 1};
        return {...next, signal: signalDescriptorFromLegacyPort(next)};
    });
