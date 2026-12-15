import type {TModuleConfig, TModuleGraph} from '../types/TModuleConfig.ts';

/** Canvas movement/selection is not a hardware change. Names and types are. */
export function synthesisSnapshot(module: TModuleConfig): string {
    const graph = (value: TModuleGraph): unknown => ({
        nodes:value.nodes.map(node=>({id:node.id,data:Object.fromEntries(
            Object.entries(node.data).filter(([key])=>!key.startsWith('_')).map(([key,value])=>
                // Class instances retain optional graph fields as undefined;
                // serialized leaf blocks omit them. Both are the same hardware.
                [key,key==='graph' && value != null ? graph(value as TModuleGraph) : value]))})),
        edges:value.edges.map(edge=>({id:edge.id,source:edge.source,target:edge.target,
            sourceHandle:edge.sourceHandle,targetHandle:edge.targetHandle,data:{wireName:edge.data?.wireName}})),
    });
    return JSON.stringify({...module,graph:graph(module.graph)});
}
