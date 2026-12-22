import {restoreExampleLayout} from '../../lib/ExampleLayout.ts';
import React, {useCallback, useState} from "react";
import {Edge} from "reactflow";
import {getFlowGraphJson} from "../../lib/ModuleGeneration.ts";
import {TReactFlowNode} from "../../types/TReactFlowNode.ts";
import {parseFlowDocument} from "../../lib/FlowFormat.ts";

type TGraphIOHookProps = {
    nodes: TReactFlowNode[]
    edges: Edge[]
    setNodes: React.Dispatch<React.SetStateAction<TReactFlowNode>[]>
    setEdges: React.Dispatch<Edge[]>
}

export const graphIOHooks = ({
                                 nodes,
                                 edges,
                                 setNodes,
                                 setEdges,
                             }: TGraphIOHookProps) => {
    const [moduleName, setModuleName] = useState("top_module");

    const exportModule = useCallback(() => {
        const flowData = getFlowGraphJson(moduleName, nodes, edges);

        const blob = new Blob([JSON.stringify(flowData, null, 2)], {
            type: "application/json",
        });
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = url;
        link.download = `${moduleName}_flowgraph.json`;
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        URL.revokeObjectURL(url);
    }, [nodes, edges, moduleName]);

    const loadGraphFromJson = useCallback(async (content: string): Promise<{
        tests?: Array<{ name: string; script: string; status?: string; clocks?: number | null; errorMsg?: string | null }>;
        simState?: { vectorSets?:import("../../lib/VectorSets.ts").VectorSet[]; signalUnits?: boolean; vectorInputs?: Record<string, string>; selectedProbeIds?: string[] };
    } | null> => {
        try {
            const parsed = parseFlowDocument(content)
            const config = parsed.document
            if (config.graph?.nodes && config.graph?.edges) {
                await restoreExampleLayout(config.graph, !!config.libraryLink?.generator)
                setNodes(config.graph.nodes)
                setEdges(config.graph.edges)
                if (config.name) setModuleName(config.name)
                return {
                    tests: config.tests ?? [],
                    simState: "simState" in config ? config.simState : undefined,
                }
            }
            throw new Error('No graph data found in file.')
        } catch (err: any) {
            console.error('Load graph failed:', err)
            return null
        }
    }, [setNodes, setEdges, setModuleName])

    const importGraph = useCallback((event: React.ChangeEvent<HTMLInputElement>) => {
        const file = event.target.files?.[0];
        if (!file) return;
        const reader = new FileReader();
        reader.onload = (e) => {
            loadGraphFromJson((e.target as FileReader).result as string)
        };
        reader.readAsText(file);
        event.target.value = "";
    }, [loadGraphFromJson]);

    const clearGraph = useCallback(() => {
        setNodes([]);
        setEdges([]);
        setModuleName("top_module");
        localStorage.removeItem("flowClipboard");
    }, [
        setNodes,
        setEdges,
        setModuleName,
    ]);

    return {
        moduleName,
        setModuleName,
        exportModule,
        importGraph,
        loadGraphFromJson,
        clearGraph,
    };
};
