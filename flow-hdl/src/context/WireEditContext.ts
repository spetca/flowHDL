import {createContext} from "react";
import type {Dispatch, SetStateAction} from "react";
import type {Edge} from "reactflow";

// Mutate the authored edges by ID. ReactFlow's display edges also contain live samples.
export const WireEditContext = createContext<Dispatch<SetStateAction<Edge[]>> | null>(null);
