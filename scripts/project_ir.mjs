// Convert a saved project using the same canvas-to-IR path as the editor.
import {readFileSync} from 'node:fs';
import {getFlowGraphJson} from '../flow-hdl/src/lib/ModuleGeneration.ts';

const {name, graph} = JSON.parse(readFileSync(process.argv[2], 'utf8'));
process.stdout.write(JSON.stringify(getFlowGraphJson(name, graph.nodes, graph.edges)));
