// Write the block library that the command line shares with the editor. Run with --check to compare only.
import {existsSync, readFileSync, writeFileSync} from 'node:fs';
import {primitiveCatalog} from '../flow-hdl/src/lib/PrimitiveCatalog.ts';
import {isDiscoverableBlock} from '../flow-hdl/src/lib/LibraryOrganization.ts';

const root = new URL('../', import.meta.url);
const target = new URL('schemas/block-library.v1.json', root);
const blocks = {};
for (const [id, Constructor] of primitiveCatalog) {
    const {title, description, algorithm, dataTypes, notes, ports} =
        JSON.parse(readFileSync(new URL(`flow-hdl/public/help/primitives/${id}.json`, root), 'utf8'));
    blocks[id] = {inLibrary: isDiscoverableBlock(id), template: new Constructor(),
        help: {title, description, algorithm, dataTypes, notes, ports}};
}
const text = JSON.stringify({format: 'flow-block-library', formatVersion: 1, blocks}, null, 1) + '\n';
if (!process.argv.includes('--check')) writeFileSync(target, text);
else if (!existsSync(target) || readFileSync(target, 'utf8').replaceAll('\r\n', '\n') !== text) {
    console.error('schemas/block-library.v1.json is out of date. Run node scripts/block-library.mjs');
    process.exit(1);
}
