import type {Edge} from "reactflow";
import type {TReactFlowNode} from "../types/TReactFlowNode.ts";
import {validateEdge} from "./Validation.ts";
import {portFormat} from "./SignalType.ts";

/** Always resolve from current graph ports, never saved/event-cached validity. */
export function edgePresentation(edge: Edge, nodes: TReactFlowNode[]) {
    const source = nodes.find(node => node.id === edge.source)?.data.outputPorts
        .find(port => port.id === edge.sourceHandle);
    const target = nodes.find(node => node.id === edge.target)?.data.inputPorts
        .find(port => port.id === edge.targetHandle);
    return {
        isValid: validateEdge(source, target).isSuccess,
        parallelization: source ? portFormat(source).parallelization : 1,
    };
}
