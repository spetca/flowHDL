import {createContext, useContext} from "react";
import type {TParam} from "../types/TBlockProps.ts";

/** The parameters of the subsystem on the canvas, which its blocks can use. */
export const LevelParametersContext = createContext<TParam[]>([]);
export const useLevelParameters = () => useContext(LevelParametersContext);
