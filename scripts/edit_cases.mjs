// Change saved designs through the editor's code. scripts/test_cli_editing.py makes the same changes with flow_cli.
import {readFileSync} from 'node:fs';
import {parseFlowDocument} from '../flow-hdl/src/lib/FlowFormat.ts';
import {upgradedGraph} from '../flow-hdl/src/lib/SignalMigration.ts';
import {commitHierarchy} from '../flow-hdl/src/lib/HierarchyEditing.ts';
import {bindParameters} from '../flow-hdl/src/lib/SubsystemParameters.ts';
import {rebuildPorts} from '../flow-hdl/src/lib/PortRebuilder.ts';
import {editBlock} from '../flow-hdl/src/lib/TypePropagation.ts';
import {withFormat} from '../flow-hdl/src/lib/SignalType.ts';

const answers = JSON.parse(readFileSync(0, 'utf8')).map(({document: text, level, block, format, params}) => {
    const {document} = parseFlowDocument(text);
    let graph = upgradedGraph(document.graph);
    const crumbs = [{moduleName: 'root', level: 0, savedNodes: graph.nodes, savedEdges: graph.edges}];
    for (const id of level) {
        graph = graph.nodes.find(node => node.id === id).data.graph;
        crumbs.push({moduleName: id, level: crumbs.length, savedNodes: graph.nodes, savedEdges: graph.edges, subsystemNodeId: id});
    }
    const {data} = graph.nodes.find(node => node.id === block);
    let patch;
    if (params) {
        const next = data.params.map(param => param.id in params ? {...param, value: params[param.id]} : param);
        patch = {params: next, ...rebuildPorts(data.id, next, data.inputPorts, data.outputPorts)};
    } else {
        patch = {outputPorts: data.outputPorts.map((port, i) => i ? port : withFormat(port, format))};
    }
    const changed = {...graph, nodes: editBlock(graph, block, patch)};
    const [root] = level.length ? commitHierarchy(crumbs, changed) : [{savedNodes: changed.nodes, savedEdges: changed.edges}];
    return bindParameters({nodes: root.savedNodes, edges: root.savedEdges}, document.params ?? []);
});
process.stdout.write(JSON.stringify(answers));
