import {portFormat} from "./SignalType.ts";
import {blockKind, getBlockContract} from "./BlockContracts.ts";
import {blockLatencyLabel, moduleLatencyLabel} from "./BlockPresentation.ts";
import {formatPortType} from "./PortType.ts";
import {inspectSignal, indexProbes, wirePins, legacyWireName} from "./SignalInspection.ts";
import type {Edge} from "reactflow";
import type {TReactFlowNode} from "../types/TReactFlowNode.ts";
import type {SignalProbe} from "./ScriptCapture.ts";

type WireDisplay = {
    nodes: TReactFlowNode[];
    edges: Edge[];
    probes?: SignalProbe[];
    hierarchy: string[];
    subsystemPrefix: string | null;
    signals: Record<string,number|string> | null;
    rtlNets: Map<string,Set<string>>;
};

export function displayWires({nodes,edges,probes,hierarchy,subsystemPrefix,signals,rtlNets}:WireDisplay) {
    const sources = new Map(nodes.map(node => [node.id,node]))
    const pins = indexProbes(probes ?? [])
    return edges.map(e => {
        const srcNode = sources.get(e.source);
        const srcPort = srcNode?.data?.outputPorts?.find(p => p.id === e.sourceHandle);
        const contract = srcNode && getBlockContract(blockKind(srcNode.data));
        const delay = moduleLatencyLabel(srcNode?.data) ?? blockLatencyLabel(contract, srcNode?.data.params ?? []) ??
            (contract?.timing.latency.kind === "fixed" && contract.timing.latency.value === 0 ? "0 clk" : undefined);
        const names = rtlNets.get(JSON.stringify([...hierarchy, e.source, e.sourceHandle]));
        const format = srcPort && portFormat(srcPort);
        const typeData = format ? {
            portWidth: format.widthValue,
            portSigned: format.signed,
            portPara: format.parallelization,
            portDataType: format.dataType,
            portFractionBits: format.fractionBits,
        } : {};

        const handle = e.sourceHandle ?? ""
        let signal: string | Map<string,string> | undefined = srcNode && srcPort && wirePins(pins,hierarchy,srcNode,handle)
        if (srcNode && srcPort && !probes) {
            const named = edges.find(x => x.source === e.source && x.sourceHandle === handle && (x.data as any)?.wireName)
            signal = (subsystemPrefix ?? "") + legacyWireName(srcNode, handle, (named?.data as any)?.wireName)
        }
        const inspection = signal && srcPort ? inspectSignal(signal, srcPort, signals) : undefined
        return {
            ...e,
            data: {
                ...(e.data ?? {}),
                ...typeData,
                portQValue: undefined,
                signalValue: inspection?.interpreted,
                signalDetail: inspection?.detail,
                signalNonzero: inspection?.nonzero,
                wireHint: [srcPort && formatPortType(portFormat(srcPort)), delay && "Source latency " + delay,
                    names && "RTL " + [...names].join(", "), inspection?.interpreted && "Value " + inspection.interpreted,
                    inspection?.raw && "Raw " + inspection.raw].filter(Boolean).join("\n"),
            },
            label: inspection?.raw,
        };
    });
}
