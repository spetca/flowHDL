import type {TReactFlowNode} from "../types/TReactFlowNode.ts";
import type {Edge} from "reactflow";
import type {TParam} from "../types/TBlockProps.ts";
import type {TModuleConfig} from "../types/TModuleConfig.ts";
import {FLOW_IR_FORMAT_VERSION} from "../constants/FlowVersions.ts";
import {upgradedGraph} from "./SignalMigration.ts";

export const getFlowGraphJson = (moduleName: string, nodes: TReactFlowNode[], edges: Edge[], params: TParam[] = []): TModuleConfig => {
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
            ...upgradedGraph({nodes, edges})
        },
        hdl: "",
        params,
        clocking: {
            domains: [{
                id: "sync",
                edge: "rising",
                reset: {mode: "synchronous", polarity: "active_high"},
            }],
        }
    }
}
