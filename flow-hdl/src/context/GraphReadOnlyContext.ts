import {createContext, useContext} from "react";

export const GraphReadOnlyContext = createContext(false);
export const useGraphReadOnly = () => useContext(GraphReadOnlyContext);
