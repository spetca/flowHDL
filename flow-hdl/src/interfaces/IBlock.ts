import {TParam} from "../types/TBlockProps.ts";
import {IPort} from "./IPort.ts";
import {TBlockId} from "../types/TBlockId.ts";
import {TCustomNodeTypes} from "../types/TCustomNodeTypes.ts";

// This is used to specify what we can update in the detail configurator.
export interface IBlockEditable {
    name: string
    combinatorial: boolean
    inputPorts: IPort[]
    outputPorts: IPort[]
    params: TParam[]
}

export interface IBlock extends IBlockEditable {
    id: TBlockId
    description: string
    type: TCustomNodeTypes
    icon: string
}