import type {TLibraryDescriptor} from '../../types/TLibraryProps.ts';
import registry from '../../lib/Registry.ts';
import {libraryDescriptions,isDiscoverableBlock} from '../../lib/LibraryOrganization.ts';
import {primitiveCatalog} from '../../lib/PrimitiveCatalog.ts';

const blockDescriptors:TLibraryDescriptor[] = [];
for (const [id, Constructor] of primitiveCatalog) {
    registry.add(id, () => new Constructor());
    if (!isDiscoverableBlock(id)) continue;
    const block = new Constructor();
    blockDescriptors.push({
        id, name: id === 'muxN' ? 'Multiplexer' : block.name,
        description: libraryDescriptions[id] ?? block.description,
        icon: block.icon, isCore: true,
    });
}

export const blockHooks = () => {
    const importBlockFromFile = (_event: unknown) => {
        console.warn('Importing Blocks is currently unsupported.');
    }

    return {blockDescriptors, importBlockFromFile};
}
