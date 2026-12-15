import mitt from "mitt";
import type {TNodeUpdatePayload} from "../types/TNodeUpdatePayload.ts";

type Events = Record<string, unknown> & {
    block_update: TNodeUpdatePayload;
    node_resize_end: {id: string; width: number; height: number};
    block_ports_removed: {id: string; inputPortIds: string[]; outputPortIds: string[]};
    detach_library: string;
    configure_generator: string;
    drill_into: {graph: {nodes: unknown[]; edges: unknown[]}; name: string; _nodeId?: string};
};

export const emitter = mitt<Events>();
