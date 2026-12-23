import React, {useCallback} from "react";
import {addEdge, useEdgesState, type Edge} from "reactflow";
import {TReactFlowNode} from "../../types/TReactFlowNode.ts";
import {Connection} from "@reactflow/core/dist/esm/types/general";
import {isPortAvailable} from "../../lib/Validation.ts";
import {propagateWidth} from "../../lib/WidthPropagation.ts";

type TEdgeHooksProps = {
    initialEdges: Edge[]
    nodes: TReactFlowNode[]
    setNodes: React.Dispatch<React.SetStateAction<TReactFlowNode[]>>
}

export const edgeHooks = ({nodes, setNodes, initialEdges}: TEdgeHooksProps) => {
    const [edges, setEdges, onEdgesChange] = useEdgesState(initialEdges);

    const onConnect = useCallback(
        (connection: Connection) => {
            if (!isPortAvailable(edges, connection)) {
                return false;
            }

            // Propagate source port's width/sign to target, then re-derive target outputs.
            setNodes(prev => propagateWidth(connection, prev as TReactFlowNode[]) as TReactFlowNode[]);

            setEdges((eds) => addEdge({...connection, type: "default"}, eds));
        },
        [nodes, edges, setEdges, setNodes]
    );

    return {
        edges,
        setEdges,
        onEdgesChange,
        onConnect,
    };
};
