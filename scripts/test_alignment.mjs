import assert from 'node:assert/strict';
import {test} from 'node:test';
import {acceptedOffsets, alignedBlocks, alignmentAtLevel} from '../flow-hdl/src/lib/Alignment.ts';
import {Block} from '../flow-hdl/src/containers/Block.ts';
import {createFlowProject, parseFlowDocument} from '../flow-hdl/src/lib/FlowFormat.ts';
import {hardwareSnapshot} from '../flow-hdl/src/lib/HardwareGraph.ts';
import {getFlowGraphJson} from '../flow-hdl/src/lib/ModuleGeneration.ts';
import {primitiveCatalog} from '../flow-hdl/src/lib/PrimitiveCatalog.ts';

const offset = {port_id: 'din_1', reference_port_id: 'din_0', amount: 8, unit: 'clocks', origins: ['x']};
const finding = (path, state, extra = {}) => ({node_id: path.at(-1), node_path: path, state, message: state,
    offsets: state === 'offset' ? [offset] : [], signature: state === 'offset' ? 'din_1+8c' : '', in_library: false, ...extra});
const all = alignedBlocks({blocks: [finding(['a'], 'offset'), finding(['b'], 'aligned'), finding(['s', 'a'], 'offset'),
    finding(['s', 't', 'c'], 'offset'), finding(['lib', 'a'], 'offset', {in_library: true}), finding(['s', 'd'], 'intentional')]});

test('Each level shows its own findings and counts those inside', () => {
    const root = alignmentAtLevel(all, []);
    assert.deepEqual([...root.nodes].map(([id, {state, label}]) => [id, state, label]),
        [['a', 'offset', '≠'], ['b', 'aligned', '='], ['s', 'offset', '2']]);
    assert.deepEqual([...root.wires], [[JSON.stringify(['a', 'din_1']), '+8 clk']]);
    assert.deepEqual(root.blocks.map(item => item.nodeId), ['a', 'b']);
    const inside = alignmentAtLevel(all, ['s']);
    assert.deepEqual([...inside.nodes].map(([id, {label}]) => [id, label]), [['a', '≠'], ['d', '✓'], ['t', '1']]);
    assert.deepEqual(alignmentAtLevel(all, ['lib']).blocks.map(item => item.state), ['offset'], 'a library can be inspected');
});

test('An accepted offset is saved with the project and is not hardware', () => {
    const node = (id, data) => ({id, type: 'defaultNode', position: {x: 0, y: 0}, data});
    const add = accepted => Object.assign(new (primitiveCatalog.get('adder'))(), accepted ? {intentionalOffset: 'din_1+8c'} : {});
    const design = accepted => [node('add', new Block(add(accepted))),
        node('sub', new Block({...add(false), id: 'module', graph: {nodes: [node('inner', add(accepted))], edges: []}}))];
    const saved = parseFlowDocument(JSON.stringify(createFlowProject('p', design(true), [])));
    assert.deepEqual(acceptedOffsets(saved.document.graph.nodes),
        [{node_path: ['add'], signature: 'din_1+8c'}, {node_path: ['sub', 'inner'], signature: 'din_1+8c'}]);
    assert.equal(hardwareSnapshot(getFlowGraphJson('p', design(true), [])), hardwareSnapshot(getFlowGraphJson('p', design(false), [])));
});
