import assert from 'node:assert/strict';
import {test} from 'node:test';
import {primitiveCatalog} from '../flow-hdl/src/lib/PrimitiveCatalog.ts';
import {propagateWidth} from '../flow-hdl/src/lib/WidthPropagation.ts';
import {rebuildPorts} from '../flow-hdl/src/lib/PortRebuilder.ts';
import {withCanonicalSignalsFromLegacy} from '../flow-hdl/src/lib/SignalMigration.ts';

const connect = (data, source) => propagateWidth(
    {source: 'x', sourceHandle: 'dout_0', target: 'unit', targetHandle: 'din_0'},
    [{id: 'x', data: {id: 'inPort', outputPorts: [{id: 'dout_0', ...source}]}}, {id: 'unit', data}])[1].data;

test('An accumulator keeps its width and follows the rest of its input format', () => {
    const block = new (primitiveCatalog.get('accumulator'))();
    const {widthValue} = block.outputPorts[0];
    const [output] = connect(block, {widthValue: 12, signed: true, fractionBits: 4, dataType: 'fixed', parallelization: 2}).outputPorts;
    assert.deepEqual([output.widthValue, output.signed, output.fractionBits, output.dataType, output.parallelization],
        [widthValue, true, 4, 'fixed', 2]);
    assert.equal(output.signal.type.scalar.fractionWidth, 4);
});

test('NCO outputs follow output_width', () => {
    const block = new (primitiveCatalog.get('nco'))();
    const params = block.params.map(p => p.id === 'output_width' ? {...p, value: 20} : p);
    const {outputPorts} = rebuildPorts('nco', params, block.inputPorts, block.outputPorts);
    assert.deepEqual(outputPorts.map(p => [p.id, p.widthValue, p.signal.type.scalar.width]), [['sin', 20, 20], ['cos', 20, 20]]);
});

test('A subsystem named like a primitive keeps its declared outputs', () => {
    for (const id of ['negate', 'ram', 'abs', 'mux2']) {
        const port = name => ({id: name, name, widthValue: 8, signed: false, dataType: 'int', fractionBits: 0, parallelization: 1});
        const data = {id, name: id, params: [], graph: {nodes: [], edges: []}, inputPorts: [port('din_0')], outputPorts: [port('dout_0')]};
        const [output] = connect(data, {widthValue: 12, signed: true, fractionBits: 0, dataType: 'int', parallelization: 1}).outputPorts;
        assert.deepEqual([output.widthValue, output.signed], [8, false], id);
    }
});

test('Loading puts reordered primitive ports in role order, also inside a subsystem', () => {
    const ids = [['delay', 'enable', 'din_0'], ['ram', 'din_1', 'we', 'din_0'], ['muxN', 'din_10', 'din_2', 'sel'], ['blackbox', 'z', 'a']];
    const nodes = ids.map(([id, ...ports]) => ({id, data: {id, inputPorts: ports.map(port => ({id: port})), outputPorts: []}}));
    const graph = {nodes: [...nodes, {id: 'sub', data: {id: 'delay', graph: {nodes, edges: []}, inputPorts: [], outputPorts: []}}], edges: []};
    const loaded = withCanonicalSignalsFromLegacy(graph);
    const order = g => g.nodes.slice(0, 4).map(n => n.data.inputPorts.map(p => p.id));
    const expected = [['din_0', 'enable'], ['din_0', 'din_1', 'we'], ['sel', 'din_2', 'din_10'], ['z', 'a']];
    assert.deepEqual(order(loaded), expected);
    assert.deepEqual(order(loaded.nodes[4].data.graph), expected);
});
