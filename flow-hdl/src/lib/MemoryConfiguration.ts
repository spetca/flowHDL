import type {IPort} from '../interfaces/IPort.ts';
import type {TParam} from '../types/TBlockProps.ts';
import {getBlockContract} from './BlockContracts.ts';
import {signalOf} from './SignalType.ts';

export const isRAM = (kind: string): boolean => !!getBlockContract(kind)?.memory;

export const ramDepth = (params: TParam[]): number => {
    const depth = Number(params.find(p => p.id === 'depth')?.value ?? 0);
    return depth >= 1 ? depth : String(params.find(p => p.id === 'words')?.value ?? '0,0,0,0').split(',').length;
};

export const ramDepthParameter = (value = 4): TParam => ({
    id: 'depth', name: 'Depth (words)', value,
    description: 'Storage capacity. Address width is ceil(log2(depth)), at least 1 bit. Remaining initial words are zero-filled.',
});

/** Addresses and controls are constraints, never inherited from a connected wire. */
export const ramInputRole = (kind: string, index: number): 'address' | 'data' | 'enable' => {
    const {writes, reads} = getBlockContract(kind)!.memory!;
    if ([...writes, ...reads].some(access => access.address === index)) return 'address';
    return writes.some(write => write.data === index) ? 'data' : 'enable';
};

export const ramInputPorts = (kind: string, params: TParam[], ports: IPort[]): IPort[] =>
    ports.map((port, index) => {
        const role = ramInputRole(kind, index);
        if (role === 'data') return port;
        const widthValue = role === 'enable' ? 1 : Math.max(1, Math.ceil(Math.log2(ramDepth(params))));
        return {...port, signal: signalOf({widthValue, signed: false})};
    });
