import {Block} from "./Block.ts";
import type {TModuleConfig, TModuleGraph} from "../types/TModuleConfig.ts";
import type {IPort} from "../interfaces/IPort.ts";
import {subsystemIdentifier} from "../lib/HierarchyIdentity.ts";

// Pulls out inports/outports so that they show externally on the module from the perspective of the enclosing flow.
const boundaryPorts = (graph: TModuleGraph, input: boolean): IPort[] => {
    const ports = graph.nodes
        .filter(node => node.data.id === (input ? "inPort" : "outPort"))
        .flatMap(node => (input ? node.data.outputPorts : node.data.inputPorts)
            .map(port => ({...port, name: node.data.name, boundaryRef: {nodeId: node.id, portId: port.id}})));
    // Normal boundary blocks often all use dout_0/din_0. Preserve existing
    // unique handles, but allocate unambiguous handles for repeated IDs.
    const counts = new Map<string, number>();
    for (const port of ports) counts.set(port.id, (counts.get(port.id) ?? 0) + 1);
    if ([...counts.values()].some(count => count > 1)) {
        return ports.map(port => ({...port,
            id: `${subsystemIdentifier(port.boundaryRef.nodeId)}__${subsystemIdentifier(port.boundaryRef.portId)}`}));
    }
    return ports;
};

// This class is used to map a given module config to our typed representation of a block.
export class Module extends Block {
    graph: TModuleGraph

    constructor(config: TModuleConfig) {
        super({
            id: config.id,
            name: config.name,
            type: "defaultNode",    // might want to make modules their own kind of node (thinking styling)
            description: config.description,
            icon: config.icon,
            combinatorial: config.combinatorial,
            inputPorts: boundaryPorts(config.graph, true),
            outputPorts: boundaryPorts(config.graph, false),
            params: structuredClone(config.params || []),
            libraryLink: config.libraryLink
        });

        this.graph = structuredClone(config.graph);
    }
}
