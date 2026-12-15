import type {TReactFlowNode} from "../types/TReactFlowNode.ts";
import type {Edge} from "reactflow";
import type {TModuleConfig} from "../types/TModuleConfig.ts";
import {FLOW_IR_FORMAT_VERSION} from "../constants/FlowVersions.ts";
import {withCanonicalSignalsFromLegacy} from "./SignalMigration.ts";

export const getFlowGraphJson = (moduleName: string, nodes: TReactFlowNode[], edges: Edge[]): TModuleConfig => {
    return {
        format: "flow-ir",
        formatVersion: FLOW_IR_FORMAT_VERSION,
        id: "module",
        name: moduleName,
        description: "",
        icon: "\\mapsto",
        combinatorial: false,
        parallelization: 1,
        graph: {
            ...withCanonicalSignalsFromLegacy({nodes, edges})
        },
        hdl: "",
        params: [],
        clocking: {
            domains: [{
                id: "sync",
                edge: "rising",
                reset: {mode: "synchronous", polarity: "active_high"},
            }],
        }
    }
}
