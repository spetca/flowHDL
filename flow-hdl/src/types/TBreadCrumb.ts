import {Edge} from "reactflow";
import {TBatchResult} from "../hooks/simulation/SimulationHooks.ts";
import type {IPort} from "../interfaces/IPort.ts";
import type {TReactFlowNode} from "./TReactFlowNode.ts";

export type TBreadCrumb = {
    moduleName: string
    level: number
    savedNodes: TReactFlowNode[]
    savedEdges: Edge[]
    subsystemNodeId?: string   // ID of the node in the parent graph this crumb drills into
    parentBatchResult?: TBatchResult | null
    parentSignalMap?: Record<string, string>
    /** Session-only tombstones allow an inner undo to restore parent wiring. */
    detachedParent?: {
        inputPorts: IPort[]; outputPorts: IPort[]; edges: Edge[];
        inputOrder: string[]; outputOrder: string[]; edgeOrder: string[];
    }
}
