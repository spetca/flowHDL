import React from "react";
import {Edge} from "reactflow";
import type {OnNodesChange, OnEdgesChange} from "reactflow";
import {Connection} from "@reactflow/core/dist/esm/types/general";
import {TReactFlowNode} from "./TReactFlowNode.ts";
import type {TParam} from "./TBlockProps.ts";
import type {TBreadCrumbsProps} from "./TBreadCrumbsProps.ts";

export type TGraphProps = TBreadCrumbsProps & {
    viewport?: React.MutableRefObject<import("reactflow").Viewport | undefined>
    searchEntries: import("../lib/BlockSearch.ts").BlockSearchEntry[]
    beforeInsert: () => void
    moduleName: string
    setModuleName: (value: string) => void
    levelParams: TParam[]
    changeLevelParams: (params: TParam[], released?: string) => void
    hdlState: import("../lib/HdlStatus.ts").HdlStatus
    isGenerating: boolean
    nodes: TReactFlowNode[]
    edges: Edge[]
    setNodes: React.Dispatch<React.SetStateAction<TReactFlowNode[]>>
    setEdges: React.Dispatch<React.SetStateAction<Edge<any>[]>>
    onNodesChange: OnNodesChange
    onEdgesChange: OnEdgesChange
    onConnect: (connection: Connection) => void
    onDrop: (event: any) => void
    onDragOver: (event: any) => void
    generateHDL: () => void
    hierarchyPath: string[]
    alignmentRequest: string
    onNodeDragStart?: (event: any, node: any) => void
    onNodeDragStop?: (event: any, node: any) => void
}
