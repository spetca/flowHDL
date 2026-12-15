import React from "react";
import {nodeHooks} from "./NodeHooks.ts";
import {edgeHooks} from "./EdgeHooks.ts";
import {graphIOHooks} from "./GraphIOHooks.ts";
import {TReactFlowNode} from "../../types/TReactFlowNode.ts";

// Serves to bundle up all flow graph hooks into a single file for convenience/orchestration.
export const graphHooks = () => {
    const nodeManagement = nodeHooks();

    const edgeManagement = edgeHooks({
        nodes: nodeManagement.nodes as TReactFlowNode[],
        setNodes: nodeManagement.setNodes as React.Dispatch<React.SetStateAction<TReactFlowNode[]>>,
    });

    const ioOperations = graphIOHooks({
        nodes: nodeManagement.nodes as TReactFlowNode[],
        edges: edgeManagement.edges,
        setNodes: nodeManagement.setNodes as React.Dispatch<React.SetStateAction<TReactFlowNode>[]>,
        setEdges: edgeManagement.setEdges,
    });

    return {
        ...nodeManagement,
        ...edgeManagement,
        ...ioOperations,
    };
};