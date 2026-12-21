// Use the same node sizes, captions, port spacing and orthogonal routes as the editor.
import assert from 'node:assert/strict';
import {readdirSync, readFileSync} from 'node:fs';
import {geometry, layoutGraph} from '../flow-hdl/exampleLayouts.ts';
import {applyExampleLayout} from '../flow-hdl/src/lib/ExampleLayout.ts';
import {withCanonicalSignalsFromLegacy} from '../flow-hdl/src/lib/SignalMigration.ts';
import {moduleFolders} from '../flow-hdl/src/lib/LibraryOrganization.ts';

let graphs = 0, blocks = 0, wires = 0;

function check(graph, name) {
    graphs++;
    blocks += graph.nodes.length;
    wires += graph.edges.length;
    const boxes = graph.nodes.map(n => ({...geometry(n), ...n.position}));
    for (const [index, a] of boxes.entries()) {
        for (const b of boxes.slice(index + 1)) {
            assert(a.x + a.width <= b.x || b.x + b.width <= a.x ||
                   a.y + a.height <= b.y || b.y + b.height <= a.y,
                   `${name} overlap between ${a.id} and ${b.id}`);
        }
        for (const edge of graph.edges) {
            const path = edge.data._route;
            for (let i = 1; i < path.length; i++) {
                const p = path[i - 1], q = path[i];
                if (Math.min(p.x, q.x) < a.x + a.width && Math.max(p.x, q.x) > a.x &&
                    Math.min(p.y, q.y) < a.y + a.height && Math.max(p.y, q.y) > a.y) {
                    throw Error(`${name} wire ${edge.id} intersects ${a.id}`);
                }
            }
        }
    }
    for (const node of graph.nodes) {
        if (node.data.graph) check(node.data.graph, name + '/' + node.id);
    }
}

for (const folder of moduleFolders) {
    const directory = new URL('../flow-hdl/public/' + folder + '/', import.meta.url);
    for (const file of readdirSync(directory).filter(f => f.endsWith('.json'))) {
        const source = JSON.parse(readFileSync(new URL(file, directory), 'utf8'));
        const graph = withCanonicalSignalsFromLegacy(source.graph);
        applyExampleLayout(graph, await layoutGraph(graph));
        check(graph, file);
    }
}
assert(graphs >= 36);
console.log(`Checked ${graphs} graphs, ${blocks} blocks and ${wires} wires`);
