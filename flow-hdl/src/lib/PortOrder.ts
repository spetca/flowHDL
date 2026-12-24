import {blockContractCatalog, blockKind} from './BlockContracts.ts';

const roleOf = (id: string): number[] | undefined => {
    const index = /^(?:din|dout)_(\d+)$/.exec(id)?.[1];
    return index ? [1, Number(index)] : blockContractCatalog.portRoles[id];
};

/** Sort a primitive's ports by role, as port_order.py does. Leave ports alone when the compiler would reject them. */
export const orderedPorts = <T extends {id: string}>(data: {id: string; graph?: unknown}, ports: T[]): T[] => {
    if (ports.length < 2 || blockContractCatalog.declaredPortOrder.includes(blockKind(data))) return ports;
    const ranked = ports.map(port => ({port, role: roleOf(port.id)}));
    if (ranked.some(({role}) => !role)) return ports;
    return ranked.sort((a, b) => a.role![0] - b.role![0] || a.role![1] - b.role![1]).map(({port}) => port);
};
