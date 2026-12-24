import rawCatalog from "../../../schemas/synthesis-targets.v1.json" with {type:"json"};

/** Facts about a target that the editor and the backend share. The backend has the code that runs it. */
export type SynthesisTarget = {
    name: string;
    label: string;
    /** Capacity of each part that Flow lists, by resource. */
    parts: Record<string, Record<string, number>>;
    /** Another target whose parts this one lists. */
    partsOf?: string;
    /** Set if the target takes parts that Flow does not list: how to write one. */
    anyPart?: string;
    resources: Record<string, string>;
    optionalResources?: string[];
    /** Whether it reports a chain of mapped cells, or delays after routing. */
    timing: 'depth' | 'routed';
    timingLabel?: string;
    /** For a target without delays: the ones that can estimate its clock, best first. */
    timedBy?: string[];
    /** The family that its timing is for, if that differs from the part being estimated. */
    referenceFamily?: string;
    kit?: {label: string; help: string};
    setupScript?: boolean;
};

export const synthesisTargets = rawCatalog.targets as Record<string, SynthesisTarget>;

export const targetParts = (id: string): string[] => {
    const {parts, partsOf} = synthesisTargets[id];
    return Object.keys(partsOf ? synthesisTargets[partsOf].parts : parts);
};

/** The targets with the same choice of part, so that switching between them keeps it. */
export const partFamily = (id: string): string => synthesisTargets[id].partsOf ?? id;
