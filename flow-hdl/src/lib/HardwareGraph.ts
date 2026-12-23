import type {Edge} from 'reactflow';
import type {TModuleConfig, TModuleGraph} from '../types/TModuleConfig.ts';
import type {Block} from '../containers/Block.ts';

type HardwareBlock = Pick<Block,'id'|'name'|'combinatorial'|'inputPorts'|'outputPorts'|'params'|'libraryLink'>;
type HardwareGraph = {
    nodes: {id:string; data:HardwareBlock & {graph?:HardwareGraph}}[];
    edges: (Pick<Edge,'id'|'source'|'target'|'sourceHandle'|'targetHandle'> & {data?:{wireName:string}})[];
};

function projectGraph(graph:TModuleGraph):HardwareGraph {
    return {
        nodes: graph.nodes.map(({id,data}) => ({id,data:{
            id:data.id, name:data.name, combinatorial:data.combinatorial,
            inputPorts:data.inputPorts, outputPorts:data.outputPorts, params:data.params,
            libraryLink:data.libraryLink, graph:data.graph && projectGraph(data.graph),
        }})),
        edges: graph.edges.map(({id,source,target,sourceHandle,targetHandle,data}) => ({
            id,source,target,sourceHandle,targetHandle,
            ...(data?.wireName ? {data:{wireName:data.wireName}} : {}),
        })),
    };
}

/** The compiler consumes hardware only. Keep layout in the saved project. */
export function hardwareModule(module:TModuleConfig) {
    const {format,formatVersion,id,name,clocking,params,parallelization,combinatorial}=module;
    return {format,formatVersion,id,name,clocking,params,parallelization,combinatorial,graph:projectGraph(module.graph)};
}

// Object property order can differ after JSON passes through the backend.
// Array order is significant for ports, node bindings and parameter lists.
function sorted(_key:string,value:unknown) {
    if (!value || typeof value!=='object' || Array.isArray(value)) return value;
    return Object.fromEntries(Object.entries(value).sort(([a],[b])=>a<b?-1:a>b?1:0));
}

export function hardwareSnapshot(module:TModuleConfig):string {
    return JSON.stringify(hardwareModule(module),sorted);
}

/** Never write ReactFlow's derived signal values or diagnostics to a project. */
export function authoredEdge(edge:Edge):Edge {
    const {label: _label, data, ...wire}=edge;
    if (!data) return wire;
    const {wireName,centerX,centerY,_route}=data;
    return {...wire,data:{wireName,centerX,centerY,_route}};
}
