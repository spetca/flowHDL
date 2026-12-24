// Type rules and random graphs through the editor's code. scripts/test_type_rules.py checks both against the compiler.
import {readFileSync} from 'node:fs';
import {accepts, inferOutputs, sameFlow} from '../flow-hdl/src/lib/TypeInference.ts';
import {connectTypes, editBlock} from '../flow-hdl/src/lib/TypePropagation.ts';
import {primitiveCatalog} from '../flow-hdl/src/lib/PrimitiveCatalog.ts';
import {rebuildPorts} from '../flow-hdl/src/lib/PortRebuilder.ts';
import {getFlowGraphJson} from '../flow-hdl/src/lib/ModuleGeneration.ts';
import {hardwareModule} from '../flow-hdl/src/lib/HardwareGraph.ts';
import {withFormat} from '../flow-hdl/src/lib/SignalType.ts';

const input = JSON.parse(readFileSync(0, 'utf8'));

const rules = input.rules.map(({rule, values, inputs, declared, factors}) => {
    try {
        return inferOutputs(rule, values, inputs, declared, factors)?.map((output, i) =>
            [output.freedom, output.signal, sameFlow(output.signal, declared[i]), accepts(output, declared[i])]) ?? null;
    } catch {
        return 'error';
    }
});

/** Build a graph as a designer would: place blocks, wire them, then change parameters and input types. */
const graphs = input.graphs.map(({blocks, wires, edits}) => {
    let nodes = blocks.map(({id, kind, params}) => {
        const data = new (primitiveCatalog.get(kind))();
        data.name = id;
        data.params = data.params.map(param => param.id in params ? {...param, value: params[param.id]} : param);
        return {id, type: 'defaultNode', position: {x: 0, y: 0},
            data: Object.assign(data, rebuildPorts(kind, data.params, data.inputPorts, data.outputPorts))};
    });
    const edges = [];
    for (const [source, output, target, handle] of wires) {
        const sourceHandle = nodes.find(node => node.id === source).data.outputPorts[output].id;
        const edge = {id: `e${edges.length}`, source, sourceHandle, target, targetHandle: handle};
        nodes = connectTypes({nodes, edges}, edge);
        edges.push(edge);
    }
    for (const [id, fields, kind] of edits) {
        const {data} = nodes.find(node => node.id === id);
        const patch = kind === 'params' ? {params: data.params.map(param => param.id in fields ? {...param, value: fields[param.id]} : param)}
            : {outputPorts: data.outputPorts.map(port => withFormat(port, fields))};
        nodes = editBlock({nodes, edges}, id, patch);
    }
    return hardwareModule(getFlowGraphJson('random', nodes, edges));
});
process.stdout.write(JSON.stringify({rules, graphs}));
