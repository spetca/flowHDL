import type {Block} from "../containers/Block.ts";

export type TNodeUpdatePayload = {
    id: string
    patch: Partial<Pick<Block, "name" | "inputPorts" | "outputPorts" | "params">>
}
