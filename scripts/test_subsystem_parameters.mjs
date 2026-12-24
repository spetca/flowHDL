import assert from 'node:assert/strict';
import {test} from 'node:test';
import {Module} from '../flow-hdl/src/containers/Module.ts';
import {primitiveCatalog} from '../flow-hdl/src/lib/PrimitiveCatalog.ts';
import {bindParameters, parameterNameError, passedParameters, releaseParameter, usable} from '../flow-hdl/src/lib/SubsystemParameters.ts';
import {connectTypes, editBlock} from '../flow-hdl/src/lib/TypePropagation.ts';
import {rebuildPorts} from '../flow-hdl/src/lib/PortRebuilder.ts';
import {portFormat} from '../flow-hdl/src/lib/SignalType.ts';
import {createFlowProject, parseFlowDocument} from '../flow-hdl/src/lib/FlowFormat.ts';
import {pinLibrarySnapshot} from '../flow-hdl/src/lib/LibrarySubsystem.ts';
import {parameterSummary} from '../flow-hdl/src/lib/NodeLayout.ts';
import {commitHierarchy} from '../flow-hdl/src/lib/HierarchyEditing.ts';

const declared = values => Object.entries(values).map(([id, value]) => ({id, name: id, description: '', value}));
const node = (id, data) => ({id, type: 'defaultNode', position: {x: 0, y: 0}, data: Object.assign(data, {name: id})});
const block = (id, kind, params = {}) => {
    const data = new (primitiveCatalog.get(kind))();
    data.params = data.params.map(param => param.id in params ? {...param, ...params[param.id]} : param);
    return node(id, Object.assign(data, rebuildPorts(kind, data.params, data.inputPorts, data.outputPorts)));
};
function draw(nodes, wires) {
    const edges = [];
    for (const wire of wires) {
        const [[source, sourceHandle = 'dout_0'], [target, targetHandle = 'din_0']] = wire.split('>').map(end => end.split('.'));
        const edge = {id: wire, source, sourceHandle, target, targetHandle};
        nodes = connectTypes({nodes, edges}, edge);
        edges.push(edge);
    }
    return {nodes, edges};
}
const uses = parameter => ({parameter});
const find = (graph, ...path) => path.reduce((data, id) => (data.graph ?? data).nodes.find(item => item.id === id).data, graph);
const value = (graph, path, name) => find(graph, ...path).params.find(param => param.id === name).value;
const output = (graph, ...path) => portFormat(find(graph, ...path).outputPorts[0]).widthValue;
const instance = (id, graph, params) => node(id, new Module({id: 'module', name: id, description: '', icon: '', combinatorial: false, graph, params}));
/** A slice whose upper bit is a parameter, so the parameter decides the type of the output. */
const slice = () => draw([block('x', 'inPort'), block('cut', 'bitSlice', {hi: uses('TOP')}), block('y', 'outPort')], ['x>cut', 'cut>y']);
const twice = () => {
    const middle = draw([block('x', 'inPort'), instance('inner', slice(), [{...declared({TOP: 0})[0], parameter: 'BITS'}]), block('y', 'outPort')], []);
    const port = find(middle, 'inner');
    return draw(middle.nodes, [`x>inner.${port.inputPorts[0].id}`, `inner.${port.outputPorts[0].id}>y`]);
};
const outer = nodes => draw([block('x', 'inPort'), ...nodes, ...nodes.map(({id}) => block('y_' + id, 'outPort'))],
    nodes.flatMap(({id, data}) => [`x>${id}.${data.inputPorts[0].id}`, `${id}.${data.outputPorts[0].id}>y_${id}`]));

test('An instance hands its values to the blocks inside, and types follow', () => {
    const graph = outer([instance('a', slice(), declared({TOP: 3})), instance('b', slice(), declared({TOP: 9})),
        instance('deep', twice(), declared({BITS: 6}))]);
    const bound = bindParameters(graph, []);
    assert.deepEqual([value(bound, ['a', 'cut'], 'hi'), value(bound, ['b', 'cut'], 'hi'), value(bound, ['deep', 'inner', 'cut'], 'hi')], [3, 9, 6]);
    assert.equal(value(bound, ['deep', 'inner'], 'TOP'), 6);
    for (const [id, width] of [['a', 4], ['b', 10], ['deep', 7]]) {
        assert.equal(output(bound, id), width);
        assert.equal(portFormat(find(bound, 'y_' + id).inputPorts[0]).widthValue, width, 'the graph around the instance follows');
        assert.equal(portFormat(find(bound, id, 'y').inputPorts[0]).widthValue, width);
    }
    assert.equal(bindParameters(bound, []), bound, 'a bound graph stays the same object');
    assert.equal(value(graph, ['a', 'cut'], 'hi'), value(slice(), ['cut'], 'hi'), 'the input is not changed');
});

test('A linked library instance takes values, but its own graph follows nothing else', () => {
    const library = instance('a', slice(), declared({TOP: 3}));
    library.data.libraryLink = {formatVersion: 1, libraryId: 'slice', revision: 'sha256:' + '0'.repeat(64), state: 'linked'};
    const graph = outer([library]);
    const edited = {...graph, nodes: editBlock(graph, 'a', {params: declared({TOP: 11})})};
    const bound = bindParameters(edited, []);
    assert.equal(output(bound, 'a'), 12);
    assert.equal(portFormat(find(bound, 'y_a').inputPorts[0]).widthValue, 12);
    assert.equal(find(bound, 'a').libraryLink.state, 'linked');
});

test('A parameter that removes a port removes its wire', () => {
    const graph = draw([block('s', 'inPort'), block('p', 'inPort'), block('q', 'inPort'), block('r', 'inPort'),
        block('mux', 'muxN', {numInputs: {value: 4}}), block('y', 'outPort')],
        ['p>mux.din_0', 'q>mux.din_1', 'r>mux.din_3', 'mux>y']);
    graph.nodes = graph.nodes.map(item => item.id !== 'mux' ? item : {...item, data: Object.assign(item.data,
        {params: item.data.params.map(param => param.id === 'numInputs' ? {...param, parameter: 'WAYS'} : param)})});
    const bound = bindParameters(graph, declared({WAYS: 2}));
    assert.deepEqual(bound.edges.map(edge => edge.id), ['p>mux.din_0', 'q>mux.din_1', 'mux>y']);
    assert.ok(bound.edges.every(edge => edge.target !== 'mux' || find(bound, 'mux').inputPorts.some(port => port.id === edge.targetHandle)));
});

test('A removed or unknown parameter leaves the last value', () => {
    const bound = bindParameters(slice(), declared({TOP: 5}));
    assert.equal(bindParameters(bound, []), bound);
    const released = releaseParameter(bound.nodes, 'TOP');
    const param = find({nodes: released}, 'cut').params.find(item => item.id === 'hi');
    assert.deepEqual([param.value, 'parameter' in param], [5, false]);
    assert.equal(releaseParameter(bound.nodes, 'OTHER')[1], bound.nodes[1]);
});

test('A value that a block cannot use never stops the editor', () => {
    for (const [kind, Block] of primitiveCatalog) for (const param of new Block().params ?? [])
        for (const bad of [0, -1, 1.5, 1e9, -1e18, 'text', '', true]) {
            const graph = draw([block('b', kind, {[param.id]: uses('P')})], []);
            const bound = bindParameters(graph, declared({P: bad}));
            assert.equal(value(bound, ['b'], param.id), bad, `${kind}.${param.id}`);
            assert.equal(bindParameters(bound, declared({P: bad})), bound);
        }
});

test('A new subsystem passes on the parameters that its blocks use', () => {
    const scope = declared({TOP: 7, OTHER: 1});
    const level = bindParameters(slice(), scope);
    const params = passedParameters(level.nodes, scope);
    assert.deepEqual(params, [{...declared({TOP: 7})[0], parameter: 'TOP'}]);
    const wrapped = bindParameters(outer([instance('a', level, params)]), declared({TOP: 2, OTHER: 1}));
    assert.equal(output(wrapped, 'a'), 3, 'the wrapped blocks still follow the parameter');
});

test('A name must be usable, and only equal kinds of value are offered', () => {
    const scope = declared({A: 1, B: true, C: 'text'});
    assert.equal(parameterNameError('GAIN_2', scope), null);
    for (const name of ['', '2X', 'a b', 'A', 'x'.repeat(65)]) assert.ok(parameterNameError(name, scope), name);
    assert.deepEqual(usable({value: 7}, scope).map(item => item.id), ['A']);
    assert.deepEqual(parameterSummary([{id: 'hi', name: 'High', value: 5, parameter: 'TOP'}])[0].label, 'High: TOP (5)');
});

test('The parameters of a design come back from its file and become those of a module', async () => {
    const graph = bindParameters(slice(), declared({TOP: 5}));
    const text = JSON.stringify(createFlowProject('cutter', graph.nodes, graph.edges, {params: declared({TOP: 5})}));
    assert.deepEqual(parseFlowDocument(text).document.params, declared({TOP: 5}));
    const module = new Module(await pinLibrarySnapshot(parseFlowDocument(text).document));
    assert.deepEqual(module.params, declared({TOP: 5}));
    const placed = bindParameters(outer([node('cutter', Object.assign(module, {params: declared({TOP: 8})}))]), []);
    assert.equal(output(placed, 'cutter'), 9);
});

test('Editing inside a subsystem keeps its parameters', () => {
    const root = bindParameters(outer([instance('a', slice(), declared({TOP: 3}))]), []);
    const crumbs = [{moduleName: 'root', level: 0, savedNodes: root.nodes, savedEdges: root.edges},
        {moduleName: 'a', level: 1, savedNodes: [], savedEdges: [], subsystemNodeId: 'a'}];
    const inside = find(root, 'a').graph;
    const changed = bindParameters({...inside}, declared({TOP: 12}));
    const [parent] = commitHierarchy(crumbs, changed);
    const graph = {nodes: parent.savedNodes, edges: parent.savedEdges};
    assert.deepEqual(find(graph, 'a').params, declared({TOP: 3}));
    assert.equal(output(graph, 'a'), 13);
});
