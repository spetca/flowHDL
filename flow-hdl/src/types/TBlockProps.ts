import type {TPortProps} from "./TPortProps.ts";
import type {TBlockId} from "./TBlockId.ts";
import type {TCustomNodeTypes} from "./TCustomNodeTypes.ts";
import type {TModuleGraph} from "./TModuleConfig.ts";
import type {LibraryLink} from "../lib/LibrarySubsystem.ts";

type TBaseParam<T> = {
    id: string
    name: string
    description: string
    value: T
    /** The name of a parameter of the surrounding subsystem. `value` is then a copy of its value. */
    parameter?: string
}

export type TBooleanParam = TBaseParam<boolean>

export type TNumberParam = TBaseParam<number> & {
    min?: number
    max?: number
}

export type TStringParam = TBaseParam<string>

export type TParam = TBooleanParam | TNumberParam | TStringParam

export type TBlockProps = {
    graph?: TModuleGraph
    libraryLink?: LibraryLink
    /** The difference in arrival that the designer accepted at this block. It is advice, not hardware. */
    intentionalOffset?: string
    id: TBlockId
    name: string
    type: TCustomNodeTypes
    description: string
    icon: string

    combinatorial: boolean
    inputPorts: TPortProps[]
    outputPorts: TPortProps[]
    params: TParam[]
}
