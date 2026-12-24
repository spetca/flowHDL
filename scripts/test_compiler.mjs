// Produce a compiler fixture with the same constructors and propagation as an editor connection.
import { InPort } from '../flow-hdl/src/containers/InPort.ts';
import { Adder } from '../flow-hdl/src/containers/Adder.ts';
import { Delay } from '../flow-hdl/src/containers/Delay.ts';
import { OutPort } from '../flow-hdl/src/containers/OutPort.ts';
import { getFlowGraphJson } from '../flow-hdl/src/lib/ModuleGeneration.ts';
import {connectTypes} from '../flow-hdl/src/lib/TypePropagation.ts';
import {withFormat} from '../flow-hdl/src/lib/SignalType.ts';

const mixed = process.argv.includes('--mixed');
const blocks = mixed ? [new InPort(), new Adder(), new OutPort(), new InPort()]
    : [new InPort(), new Delay(), new OutPort()];
const nodes = blocks.map((data, index) => {
    data.name = ['x', 'unit', 'y', 'b'][index];
    return {id: data.name, type: data.type, data, position: {x: index * 200, y: 0}};
});
const edit = (node, changes) => Object.assign(node.data, {outputPorts: [withFormat(node.data.outputPorts[0], changes)]});
edit(nodes[0], {widthValue: 8, dataType: mixed ? 'complex' : 'fixed', fractionBits: mixed ? 0 : 3, parallelization: 2});
const edges = [];
function connect(source, target, targetHandle = 'din_0') {
    edges.push({id: 'e' + edges.length, type: 'default', source, target, sourceHandle: 'dout_0', targetHandle});
}
connect('x', 'unit');
if (mixed) {
    edit(nodes[3], {widthValue: 8, parallelization: 2});
    connect('b', 'unit', 'din_1');
}
connect('unit', 'y');
const wired = edges.reduce((current, edge) => connectTypes({nodes: current, edges}, edge), nodes);
process.stdout.write(JSON.stringify(getFlowGraphJson(mixed ? 'mixed_add' : 'parallel_delay', wired, edges)));
