import {useState} from "react";
import {nodeHooks} from "./NodeHooks.ts";
import {edgeHooks} from "./EdgeHooks.ts";
import type {TParam} from "../../types/TBlockProps.ts";
import type {TReactFlowNode} from "../../types/TReactFlowNode.ts";
import type {TModuleConfig, TFlowProject} from "../../types/TModuleConfig.ts";

/** One mounted editor owns one project. Only the visible level changes in place. */
export const graphHooks = (initial: TModuleConfig | TFlowProject) => {
    const [moduleName, setModuleName] = useState(initial.name || "top_module");
    const [designParams, setDesignParams] = useState<TParam[]>(initial.params ?? []);
    const nodeManagement = nodeHooks(initial.graph.nodes);
    const edgeManagement = edgeHooks({
        nodes: nodeManagement.nodes as TReactFlowNode[],
        setNodes: nodeManagement.setNodes as React.Dispatch<React.SetStateAction<TReactFlowNode[]>>,
        initialEdges: initial.graph.edges,
    });
    return {...nodeManagement, ...edgeManagement, moduleName, setModuleName, designParams, setDesignParams};
};
