import type { IPort, PortFormat } from "../interfaces/IPort.ts";

/** A library port states its format by its descriptor or, in block definitions, by separate values. */
export type TPortProps = Pick<IPort, "name" | "description"> & Partial<Pick<IPort, "id" | "boundaryRef" | "minWidth" | "maxWidth">>
    & (Pick<IPort, "signal"> | (Pick<PortFormat, "widthValue" | "signed"> & Partial<PortFormat>))
