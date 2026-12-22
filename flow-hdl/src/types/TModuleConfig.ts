import type {Edge} from "reactflow";
import type {TParam} from "./TBlockProps.ts";
import type {TBlockId} from "./TBlockId.ts";
import type {TReactFlowNode} from "./TReactFlowNode.ts";
import type {LibraryLink} from "../lib/LibrarySubsystem.ts";

// Defines the shape of a json module that is imported into the system.
export type TModuleConfig = {
    libraryLink?: LibraryLink
    format: "flow-ir"
    formatVersion: 2
    id: TBlockId
    name: string
    description: string
    icon: string
    combinatorial: boolean
    parallelization: number
    graph: TModuleGraph,
    hdl: string,
    params: TParam[]
    clocking?: {
        domains: Array<{
            id: "sync"
            edge: "rising"
            reset: {mode: "synchronous"; polarity: "active_high"}
        }>
    }
    tests?: Array<{ name: string; script: string }>
}

export type TFlowProject = Omit<TModuleConfig, "format" | "formatVersion" | "tests"> & {
    format: "flow-project"
    formatVersion: 2
    tests?: Array<{
        id?: string
        name: string
        script: string
        status?: string
        clocks?: number | null
        errorMsg?: string | null
    }>
    simState?: {
        vectorSets?: import("../lib/VectorSets.ts").VectorSet[]
        signalUnits?: boolean; vectorInputs?: Record<string, string>
        selectedProbeIds?: string[]
    }
}

export type TModuleGraph = {
    dataLatency?: number
    gradientDelay?: number
    nodes: TReactFlowNode[]
    edges: Edge[]
}
