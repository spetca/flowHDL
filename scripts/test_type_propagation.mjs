import assert from 'node:assert/strict';
import {test} from 'node:test';
import {primitiveCatalog} from '../flow-hdl/src/lib/PrimitiveCatalog.ts';
import {connectTypes, editBlock, propagateTypes} from '../flow-hdl/src/lib/TypePropagation.ts';
import {commitHierarchy} from '../flow-hdl/src/lib/HierarchyEditing.ts';
import {rebuildPorts} from '../flow-hdl/src/lib/PortRebuilder.ts';
import {upgradedGraph} from '../flow-hdl/src/lib/SignalMigration.ts';
import {portFormat, signalOf, withFormat} from '../flow-hdl/src/lib/SignalType.ts';

const connect = (data, source) => connectTypes(
    {nodes: [{id: 'x', data: {id: 'inPort', params: [], inputPorts: [], outputPorts: [{id: 'dout_0', signal: signalOf(source)}]}}, {id: 'unit', data}], edges: []},
    {source: 'x', sourceHandle: 'dout_0', target: 'unit', targetHandle: 'din_0'})[1].data;

/** Draw blocks and wires in the given order, as on the canvas. Wires are "source[.port]>target[.port]". */
function draw(blocks, wires) {
    let nodes = Object.entries(blocks).map(([id, [kind, params = {}]]) => {
        const data = new (primitiveCatalog.get(kind))();
        data.name = id;
        data.params = data.params.map(param => param.id in params ? {...param, value: params[param.id]} : param);
        return {id, type: 'defaultNode', position: {x: 0, y: 0},
            data: Object.assign(data, rebuildPorts(kind, data.params, data.inputPorts, data.outputPorts))};
    });
    const edges = [];
    for (const wire of wires) {
        const [[source, sourceHandle = 'dout_0'], [target, targetHandle = 'din_0']] = wire.split('>').map(end => end.split('.'));
        const edge = {id: wire, source, sourceHandle, target, targetHandle};
        nodes = connectTypes({nodes, edges}, edge);
        edges.push(edge);
    }
    return {nodes, edges};
}
const find = (graph, id) => (graph.nodes ?? graph).find(node => node.id === id).data;
const type = port => (({widthValue, signed, fractionBits}) => [widthValue, signed, fractionBits])(portFormat(port));
const out = (graph, id, index = 0) => type(find(graph, id).outputPorts[index]);
const setOutput = (graph, id, fields) => ({...graph, nodes: editBlock(graph, id,
    {outputPorts: find(graph, id).outputPorts.map((port, i) => i ? port : withFormat(port, fields))})});
const setParam = (graph, id, name, value) => ({...graph, nodes: editBlock(graph, id,
    {params: find(graph, id).params.map(param => param.id === name ? {...param, value} : param)})});
const wiresAgree = graph => graph.edges.every(edge => JSON.stringify(type(find(graph, edge.source).outputPorts.find(p => p.id === edge.sourceHandle)))
    === JSON.stringify(type(find(graph, edge.target).inputPorts.find(p => p.id === edge.targetHandle))));

test('An edited input type reaches every block after it', () => {
    let graph = draw({x: ['inPort'], b: ['inPort'], add: ['adder'], z: ['delay'], neg: ['negate'], y: ['outPort']},
        ['x>add', 'b>add.din_1', 'add>z', 'z>neg', 'neg>y']);
    assert.deepEqual(out(graph, 'neg'), [18, true, 0]);
    graph = setOutput(graph, 'x', {widthValue: 20, dataType: 'fixed', fractionBits: 6});
    assert.deepEqual(['add', 'z', 'neg'].map(id => out(graph, id)), [[23, true, 6], [23, true, 6], [24, true, 6]]);
    assert.deepEqual(type(find(graph, 'y').inputPorts[0]), [24, true, 6]);
    assert.ok(wiresAgree(graph));
    const {scalar} = find(graph, 'y').inputPorts[0].signal.type;
    assert.deepEqual(scalar, {kind: 'fixed', signed: true, width: 24, fractionWidth: 6});
});

test('An upstream wire added last updates the graph after it', () => {
    let graph = draw({x: ['inPort'], z: ['delay'], abs: ['abs'], y: ['outPort']}, ['z>abs', 'abs>y']);
    graph = setOutput(graph, 'x', {widthValue: 9});
    graph = {...graph, nodes: connectTypes(graph, {source: 'x', sourceHandle: 'dout_0', target: 'z', targetHandle: 'din_0'})};
    assert.deepEqual(type(find(graph, 'y').inputPorts[0]), [9, false, 0]);
});

test('A changed parameter updates the output and what follows', () => {
    let graph = draw({x: ['inPort'], gain: ['gain'], cut: ['bitSlice'], osc: ['nco'], y: ['outPort'], s: ['outPort']},
        ['x>gain', 'gain>y', 'osc.sin>s']);
    graph = setOutput(graph, 'x', {signed: false});
    assert.deepEqual(out(graph, 'gain'), [16, true, 0], 'the designer may keep a signed output');
    graph = setOutput(graph, 'gain', {signed: false});
    graph = setParam(graph, 'gain', 'gain', -3);
    assert.deepEqual(type(find(graph, 'y').inputPorts[0]), [16, true, 0]);
    graph = setParam(graph, 'osc', 'output_width', 20);
    assert.deepEqual(type(find(graph, 's').inputPorts[0]), [20, true, 0]);
    graph = setParam(setParam(graph, 'cut', 'hi', 11), 'cut', 'lo', 2);
    assert.deepEqual(out(graph, 'cut'), [10, false, 0]);
});

test('A chosen output format stays while the block can use it', () => {
    let graph = draw({x: ['inPort'], neg: ['negate'], y: ['outPort']}, ['x>neg', 'neg>y']);
    graph = setOutput(graph, 'neg', {widthValue: 24});
    assert.deepEqual(type(find(graph, 'y').inputPorts[0]), [24, true, 0]);
    graph = setOutput(graph, 'x', {widthValue: 12});
    assert.deepEqual(out(graph, 'neg'), [24, true, 0], 'still wide enough');
    graph = setOutput(graph, 'x', {widthValue: 30});
    assert.deepEqual(type(find(graph, 'y').inputPorts[0]), [31, true, 0], 'no longer wide enough');
    graph = setOutput(graph, 'x', {widthValue: 12});
    assert.deepEqual(out(graph, 'neg'), [13, true, 0], 'follows again');
});

test('A Quantize block keeps its declared format and stops the change', () => {
    let graph = draw({x: ['inPort'], q: ['quantize'], z: ['delay']}, ['x>q', 'q>z']);
    const before = out(graph, 'z');
    graph = setOutput(graph, 'x', {widthValue: 30, parallelization: 2});
    assert.deepEqual(out(graph, 'z'), before);
    assert.deepEqual(find(graph, 'q').outputPorts.map(p => portFormat(p).parallelization), [2, 2]);
    assert.equal(portFormat(find(graph, 'z').outputPorts[0]).parallelization, 2);
});

test('A selector output holds every wired input and ignores open ones', () => {
    let graph = draw({a: ['inPort'], b: ['inPort'], mux: ['mux2']}, []);
    graph = setOutput(setOutput(graph, 'a', {widthValue: 8, signed: false}), 'b', {widthValue: 8});
    const wire = (source, targetHandle) => {
        const edge = {id: targetHandle, source, sourceHandle: 'dout_0', target: 'mux', targetHandle};
        graph = {nodes: connectTypes(graph, edge), edges: [...graph.edges, edge]};
    };
    wire('a', 'din_0');
    assert.deepEqual(out(graph, 'mux'), [8, false, 0]);
    wire('b', 'din_1');
    assert.deepEqual(out(graph, 'mux'), [9, true, 0]);
});

test('A feedback loop settles, and a loop that grows is left open', () => {
    const blocks = {x: ['inPort'], add: ['adder'], q: ['quantize'], z: ['delay'], y: ['outPort']};
    let graph = draw(blocks, ['x>add', 'add>q', 'q>z', 'z>add.din_1', 'z>y']);
    assert.ok(wiresAgree(graph));
    graph = setOutput(graph, 'q', {widthValue: 21});
    assert.ok(wiresAgree(graph));
    assert.deepEqual([out(graph, 'add'), out(graph, 'z')], [[24, true, 7], [21, true, 7]]);
    let growing = draw({x: ['inPort'], add: ['adder'], z: ['delay'], y: ['outPort']}, ['x>add', 'add>z', 'z>add.din_1', 'z>y']);
    growing = setOutput(growing, 'x', {widthValue: 24});
    const open = growing.edges.filter(edge => !wiresAgree({...growing, edges: [edge]}));
    assert.deepEqual(open.map(edge => edge.id), ['z>add.din_1'], 'only the closing wire disagrees');
    assert.deepEqual(out(growing, 'z'), [25, true, 0]);
});

const permutations = list => list.length < 2 ? [list]
    : list.flatMap((item, i) => permutations(list.toSpliced(i, 1)).map(rest => [item, ...rest]));

test('A loop takes the format that enters it, in any drawing order and after any edit', () => {
    const accumulate = {x: ['inPort'], add: ['adder'], q: ['quantize'], z: ['delay'], y: ['outPort']};
    const hold = {x: ['inPort'], m: ['mux2'], z: ['delay'], y: ['outPort']};
    for (const [blocks, wires, fields] of [
        [accumulate, ['x>add', 'add>q', 'q>z', 'z>add.din_1', 'z>y'], {parallelization: 2}],
        [accumulate, ['x>add', 'add>q', 'q>z', 'z>add.din_1', 'z>y'], {dataType: 'complex'}],
        [hold, ['x>m', 'm>z', 'z>m.din_1', 'z>y'], {widthValue: 12, dataType: 'fixed', fractionBits: 4}],
        [hold, ['x>m', 'm>z', 'z>m.din_1', 'z>y'], {parallelization: 4}]]) {
        for (const order of permutations(wires)) {
            let early = setOutput(draw(blocks, []), 'x', fields);
            const edges = [];
            for (const wire of order) {
                const [[source, sourceHandle = 'dout_0'], [target, targetHandle = 'din_0']] = wire.split('>').map(end => end.split('.'));
                const edge = {id: wire, source, sourceHandle, target, targetHandle};
                early = {nodes: connectTypes({nodes: early.nodes, edges}, edge), edges};
                edges.push(edge);
            }
            const late = setOutput(draw(blocks, order), 'x', fields);
            for (const graph of [early, late]) {
                assert.ok(wiresAgree(graph), order.join(' '));
                assert.equal(portFormat(find(graph, 'y').inputPorts[0]).parallelization, fields.parallelization ?? 1);
                assert.equal(find(graph, 'z').outputPorts[0].signal.type.complexity, fields.dataType === 'complex' ? 'complex' : 'real');
            }
        }
    }
});

test('A chosen format in a loop survives edits before it', () => {
    const blocks = {x: ['inPort'], s: ['inPort'], m: ['mux2'], z: ['delay'], y: ['outPort']};
    const wires = ['x>m', 's>m.sel', 'm>z', 'z>m.din_1', 'z>y'];
    const start = setOutput(setOutput(draw(blocks, wires), 's', {widthValue: 1, signed: false}), 'x', {widthValue: 12});
    assert.deepEqual(out(start, 'm'), [12, true, 0]);
    const chosen = setOutput(start, 'm', {widthValue: 20});
    assert.ok(wiresAgree(chosen));
    const wire = {source: 'x', sourceHandle: 'dout_0', target: 'm', targetHandle: 'din_0'};
    for (const [graph, width] of [[setOutput(chosen, 'x', {widthValue: 10}), 20], [setOutput(chosen, 'x', {widthValue: 14}), 20],
        [setOutput(chosen, 's', {}), 20], [{...chosen, nodes: connectTypes(chosen, wire)}, 20],
        [setOutput(chosen, 'x', {widthValue: 24}), 24], [setOutput(chosen, 'm', {widthValue: 12}), 12],
        [setOutput(setOutput(chosen, 'm', {widthValue: 12}), 'x', {widthValue: 9}), 9], [setOutput(start, 'x', {widthValue: 9}), 9]]) {
        assert.deepEqual(out(graph, 'm'), [width, true, 0]);
        assert.ok(wiresAgree(graph));
    }
});

test('Nested loops settle, and a loop that grows does not hold up another', () => {
    const blocks = {x: ['inPort'], m1: ['mux2'], z1: ['delay'], m2: ['mux2'], z2: ['delay'], m3: ['mux2'], w: ['delay'], neg: ['negate'], y: ['outPort']};
    let graph = draw(blocks, ['x>m1', 'm1>z1', 'z1>m2', 'm2>z2', 'z2>m3', 'm3>w', 'w>m2.din_1', 'z2>m1.din_1', 'x>neg', 'neg>m3.din_1', 'w>y']);
    graph = setOutput(graph, 'x', {widthValue: 20});
    assert.ok(wiresAgree(graph));
    assert.deepEqual(out(graph, 'w'), [21, true, 0]);
    graph = setOutput(graph, 'x', {widthValue: 9});
    assert.ok(wiresAgree(graph));
    assert.deepEqual(out(graph, 'm1'), [10, true, 0], 'nothing was chosen, so the loop narrows again');
    graph = draw({x: ['inPort'], m: ['mux2'], z: ['delay'], add: ['adder'], d: ['delay']},
        ['x>add', 'add>d', 'd>add.din_1', 'x>m', 'm>z', 'z>m.din_1']);
    graph = setOutput(graph, 'x', {widthValue: 20});
    assert.deepEqual(graph.edges.filter(edge => !wiresAgree({...graph, edges: [edge]})).map(edge => edge.id), ['d>add.din_1']);
});

test('An output follows after an edit that made no sense for a moment', () => {
    let graph = draw({x: ['inPort'], cut: ['bitSlice'], y: ['outPort']}, ['x>cut', 'cut>y']);
    graph = setParam(setParam(graph, 'cut', 'lo', 8), 'cut', 'hi', 11);
    assert.deepEqual(type(find(graph, 'y').inputPorts[0]), [4, false, 0]);
    graph = draw({a: ['inPort'], b: ['inPort'], m: ['mux2']}, ['a>m', 'b>m.din_1']);
    for (const id of ['a', 'b']) graph = setOutput(graph, id, {widthValue: 8, parallelization: 2});
    assert.deepEqual(out(graph, 'm'), [8, true, 0]);
});

test('A chosen format survives rewiring, and library formats already fit their inputs', () => {
    let graph = draw({x: ['inPort'], g: ['gain'], neg: ['negate']}, []);
    for (const id of ['g', 'neg']) {
        graph = setOutput(graph, id, {widthValue: 32});
        const wire = {source: 'x', sourceHandle: 'dout_0', target: id, targetHandle: 'din_0'};
        for (let i = 0; i < 2; i++) graph = {...graph, nodes: connectTypes(graph, wire)};
        assert.deepEqual(out(graph, id), [32, true, 0]);
    }
    graph = draw({a: ['adder'], s: ['subtractor'], m: ['multiplier'], g: ['gain']}, []);
    assert.deepEqual(['a', 's', 'm', 'g'].map(id => out(graph, id)[0]), [17, 17, 32, 16]);
});

test('Only data wires decide the format', () => {
    let graph = draw({x: ['inPort'], s: ['inPort'], m: ['mux2'], r: ['ram'], left: ['bitShiftLeft']}, ['x>r.din_1']);
    const [address, , enable] = find(graph, 'r').inputPorts.map(type);
    graph = setOutput(graph, 's', {widthValue: 9, signed: false});
    for (const [target, targetHandle] of [['m', 'sel'], ['r', 'din_0'], ['r', find(graph, 'r').inputPorts[2].id]])
        graph = {...graph, nodes: connectTypes(graph, {source: 's', sourceHandle: 'dout_0', target, targetHandle})};
    assert.deepEqual(out(graph, 'm'), [16, true, 0]);
    assert.deepEqual([0, 2].map(i => type(find(graph, 'r').inputPorts[i])), [address, enable]);
    graph = setOutput(draw({x: ['inPort'], f: ['fir'], acc: ['accumulator']}, ['x>f', 'x>acc']), 'x', {signed: false});
    for (const id of ['f', 'acc']) graph = setOutput(graph, id, {signed: false});
    graph = setParam(graph, 'f', 'coefficients', '0.5,-0.0000001,1');
    assert.deepEqual(out(graph, 'f')[1], false, 'a coefficient that rounds to zero has no sign');
    graph = setParam(graph, 'f', 'coefficients', '0.5,-0.5,1');
    assert.deepEqual(out(graph, 'f')[1], true);
    graph = setOutput(graph, 'x', {signed: true});
    assert.deepEqual(out(graph, 'acc')[1], true);
});

const subsystem = (inner, link) => ({id: 'sub', position: {x: 0, y: 0}, data: Object.assign(new (primitiveCatalog.get('delay'))(), {
    id: 'delay', name: 'sub', params: [], graph: inner, ...(link ? {libraryLink: {state: link}} : {}),
    inputPorts: [{...find(inner, 'i').outputPorts[0], id: 'in', boundaryRef: {nodeId: 'i', portId: 'dout_0'}}],
    outputPorts: [{...find(inner, 'o').inputPorts[0], id: 'out', boundaryRef: {nodeId: 'o', portId: 'din_0'}}]})});

test('Types pass through a subsystem, but a linked library keeps its interface', () => {
    const inner = draw({i: ['inPort'], neg: ['negate'], o: ['outPort']}, ['i>neg', 'neg>o']);
    for (const link of [undefined, 'detached', 'linked']) {
        let graph = draw({x: ['inPort'], y: ['outPort']}, []);
        graph.nodes.push(subsystem(inner, link));
        for (const [source, sourceHandle, target, targetHandle] of [['x', 'dout_0', 'sub', 'in'], ['sub', 'out', 'y', 'din_0']]) {
            const edge = {id: target, source, sourceHandle, target, targetHandle};
            graph = {nodes: connectTypes(graph, edge), edges: [...graph.edges, edge]};
        }
        const before = JSON.stringify(find(graph, 'sub').graph);
        graph = setOutput(graph, 'x', {widthValue: 10});
        const sub = find(graph, 'sub');
        if (link === 'linked') {
            assert.equal(JSON.stringify(sub.graph), before);
            assert.deepEqual(type(sub.inputPorts[0]), [16, true, 0]);
        } else {
            assert.deepEqual(type(find(sub.graph, 'neg').outputPorts[0]), [11, true, 0]);
            assert.deepEqual(type(find(graph, 'y').inputPorts[0]), [11, true, 0]);
        }
    }
});

test('An edit inside a subsystem updates the graph around it', () => {
    const inner = draw({i: ['inPort'], neg: ['negate'], o: ['outPort']}, ['i>neg', 'neg>o']);
    const parent = draw({z: ['delay'], y: ['outPort']}, ['z>y']);
    parent.nodes.push(subsystem(inner));
    parent.edges.push({id: 'e', source: 'sub', sourceHandle: 'out', target: 'z', targetHandle: 'din_0'});
    parent.nodes = propagateTypes(parent, ['sub']);
    assert.deepEqual(type(find(parent, 'y').inputPorts[0]), [17, true, 0]);
    const edited = setOutput(inner, 'neg', {widthValue: 40});
    const crumbs = [{moduleName: 'root', level: 0, savedNodes: parent.nodes, savedEdges: parent.edges},
        {moduleName: 'sub', level: 1, savedNodes: [], savedEdges: [], subsystemNodeId: 'sub'}];
    const [root] = commitHierarchy(crumbs, edited);
    assert.deepEqual(type(find({nodes: root.savedNodes}, 'y').inputPorts[0]), [40, true, 0]);
});

test('Editing keeps block classes, identities and unrelated blocks', () => {
    const graph = draw({x: ['inPort'], z: ['delay'], other: ['delay']}, ['x>z']);
    const next = setOutput(graph, 'x', {widthValue: 5});
    assert.equal(next.nodes[2], graph.nodes[2]);
    assert.equal(Object.getPrototypeOf(find(next, 'z')), Object.getPrototypeOf(find(graph, 'z')));
    const same = editBlock(graph, 'x', {name: 'renamed'});
    assert.equal(same[1], graph.nodes[1]);
    // A half-typed value must not throw inside the editor's state update.
    for (const widthValue of [0, NaN, -1, 1.5]) assert.throws(() => setOutput(graph, 'x', {widthValue}), /positive integer/);
    const gain = setParam(draw({x: ['inPort'], g: ['gain']}, ['x>g']), 'g', 'gain', '');
    assert.deepEqual(out(gain, 'g'), [16, true, 0]);
});

test('A subtractor of unsigned values keeps a chosen sign and follows the width', () => {
    let graph = draw({a: ['inPort'], b: ['inPort']}, []);
    for (const id of ['a', 'b']) graph = setOutput(graph, id, {widthValue: 8, signed: false});
    const [sub] = draw({s: ['subtractor']}, []).nodes;
    graph.nodes.push(sub);
    for (const [source, targetHandle] of [['a', 'din_0'], ['b', 'din_1']]) {
        const edge = {id: source, source, sourceHandle: 'dout_0', target: 's', targetHandle};
        graph = {nodes: connectTypes(graph, edge), edges: [...graph.edges, edge]};
    }
    assert.deepEqual(out(graph, 's'), [9, false, 0]); // Unsigned unless the designer asks for a sign.
    graph = setOutput(graph, 's', {signed: true});
    assert.deepEqual(out(graph, 's'), [9, true, 0]);
    graph = setOutput(graph, 'a', {widthValue: 12});
    assert.deepEqual(out(graph, 's'), [13, true, 0]);
    graph = setOutput(graph, 's', {signed: false});
    graph = setOutput(graph, 'a', {widthValue: 10});
    assert.deepEqual(out(graph, 's'), [11, false, 0]);
});

test('An accumulator keeps its width and follows the rest of its input format', () => {
    const block = new (primitiveCatalog.get('accumulator'))();
    const {widthValue} = portFormat(block.outputPorts[0]);
    const [output] = connect(block, {widthValue: 12, signed: true, fractionBits: 4, dataType: 'fixed', parallelization: 2}).outputPorts;
    assert.deepEqual(portFormat(output), {widthValue, signed: true, fractionBits: 4, dataType: 'fixed', parallelization: 2});
    assert.equal(output.signal.type.scalar.fractionWidth, 4);
});

test('A subsystem named like a primitive keeps its declared outputs', () => {
    for (const id of ['negate', 'ram', 'abs', 'mux2']) {
        const port = name => ({id: name, name, signal: signalOf({widthValue: 8, signed: false})});
        const data = {id, name: id, params: [], graph: {nodes: [], edges: []}, inputPorts: [port('din_0')], outputPorts: [port('dout_0')]};
        const [output] = connect(data, {widthValue: 12, signed: true, fractionBits: 0, dataType: 'int', parallelization: 1}).outputPorts;
        assert.deepEqual(type(output), [8, false, 0], id);
    }
});

test('Loading puts reordered primitive ports in role order, also inside a subsystem', () => {
    const ids = [['delay', 'enable', 'din_0'], ['ram', 'din_1', 'we', 'din_0'], ['muxN', 'din_10', 'din_2', 'sel'], ['blackbox', 'z', 'a']];
    const nodes = ids.map(([id, ...ports]) => ({id, data: {id, inputPorts: ports.map(port => ({id: port})), outputPorts: []}}));
    const graph = {nodes: [...nodes, {id: 'sub', data: {id: 'delay', graph: {nodes, edges: []}, inputPorts: [], outputPorts: []}}], edges: []};
    const loaded = upgradedGraph(graph);
    const order = g => g.nodes.slice(0, 4).map(n => n.data.inputPorts.map(p => p.id));
    const expected = [['din_0', 'enable'], ['din_0', 'din_1', 'we'], ['sel', 'din_2', 'din_10'], ['z', 'a']];
    assert.deepEqual(order(loaded), expected);
    assert.deepEqual(order(loaded.nodes[4].data.graph), expected);
});
