import {Node} from "@reactflow/core";
import type {NodeProps} from "reactflow";
import {Block} from "../containers/Block.ts";
import {TCustomNodeTypes} from "./TCustomNodeTypes.ts";

// This type serves to fix the open types on the React flow node type, so
// we can more easily see the types as they are fed down into our custom nodes.
export type TReactFlowNode = Node<Block, TCustomNodeTypes>
export type TNodeRenderProps = NodeProps<Block>
