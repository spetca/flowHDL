// Convert a saved project using the same canvas-to-IR path as the editor.
import {readFileSync} from 'node:fs';
import {getFlowGraphJson} from '../flow-hdl/src/lib/ModuleGeneration.ts';

import {parseFlowDocument} from '../flow-hdl/src/lib/FlowFormat.ts';
import {hardwareModule} from '../flow-hdl/src/lib/HardwareGraph.ts';

const {name, graph} = parseFlowDocument(readFileSync(process.argv[2], 'utf8')).document;
process.stdout.write(JSON.stringify(hardwareModule(getFlowGraphJson(name, graph.nodes, graph.edges))));
