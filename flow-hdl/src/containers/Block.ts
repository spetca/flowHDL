import type {TBlockProps, TParam} from "../types/TBlockProps.ts";
import {Port} from "./Port.ts";
import type {IBlock, IBlockEditable} from "../interfaces/IBlock.ts";
import type {IPort} from "../interfaces/IPort.ts";
import type {TBlockId} from "../types/TBlockId.ts";
import type {TCustomNodeTypes} from "../types/TCustomNodeTypes.ts";

export class Block implements IBlock {
    graph?: TBlockProps["graph"]
    libraryLink?: TBlockProps["libraryLink"]
    intentionalOffset?: string
    id: TBlockId
    name: string
    type: TCustomNodeTypes
    description: string
    icon: string
    combinatorial: boolean
    inputPorts: IPort[]
    outputPorts: IPort[]
    params: TParam[]

    constructor({
                    id,
                    name,
                    type,
                    description,
                    icon,
                    combinatorial,
                    inputPorts,
                    outputPorts,
                    params,
                    graph,
                    libraryLink,
                    intentionalOffset
                }: TBlockProps) {
        if (id == null) {
            throw new Error('Block id property cannot be null.');
        }
        this.id = id;

        if (name == null) {
            throw new Error('Block name property cannot be null.');
        }
        this.name = name;

        if (type == null) {
            console.log('Using default node for block');
        }
        this.type = type;

        this.description = description;
        this.icon = icon;

        this.combinatorial = combinatorial;
        this.inputPorts = inputPorts.map(p => new Port(p));
        this.outputPorts = outputPorts.map(p => new Port(p));
        this.params = params;
        // Reconstruction is used by propagation, hierarchy commits and clipboard paste.
        // Never turn an inspectable subsystem into a leaf block on these paths.
        if (graph) this.graph = structuredClone(graph);
        if (libraryLink) this.libraryLink = {...libraryLink};
        if (intentionalOffset) this.intentionalOffset = intentionalOffset;
    }

    // Accepts an update block object, whose entries if non-empty should
    // represent the entire state of the new object, not just the delta.
    update(updates: IBlockEditable) {
        this.name = updates.name ?? this.name;
        this.combinatorial = updates.combinatorial ?? this.combinatorial;
        this.inputPorts = updates.inputPorts ?? this.inputPorts;
        this.outputPorts = updates.outputPorts ?? this.outputPorts;
        this.params = updates.params ?? this.params;
    }
}
