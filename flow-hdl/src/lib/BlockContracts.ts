import rawCatalog from "../../../schemas/block-contracts.v1.json" with {type:"json"};
import type {TParam} from "../types/TBlockProps.ts";

export type BlockStatus = "verified" | "implemented" | "boundary" | "hierarchy" | "external" | "experimental";
export type TimingValue =
    | {kind: "fixed"; value: number}
    | {kind: "parameter"; parameter: string}
    | {kind: "graph" | "external"};

export type ParameterContract = {
    type: "boolean" | "integer" | "number" | "string" | "enum" | "integerList";
    required: boolean;
    default: unknown;
    minimum?: number;
    maximum?: number;
    allowed?: unknown[];
};

export type BlockContract = {
    displayName: string;
    category: string;
    status: BlockStatus;
    signalProfile: string;
    parameters: Record<string, ParameterContract>;
    interface: {controlInputs: Record<string, {minimumWidth: number; maximumWidth: number; signed: boolean; presentWhen: string | null}>};
    inferenceRule: string;
    timing: {latency: TimingValue; initiationInterval: TimingValue};
    implementation: {lowering: string; hardwareSimulation: boolean; verilog: boolean; synthesis: "verified" | "implemented" | "external" | "unsupported"};
};

type Catalog = {
    format: "flow-block-contracts";
    formatVersion: 1;
    portRoles: Record<string, number[]>;
    declaredPortOrder: string[];
    signalProfiles: Record<string, {description: string}>;
    blocks: Record<string, BlockContract>;
};

export const blockContractCatalog = rawCatalog as Catalog;

export function getBlockContract(kind: string): BlockContract | undefined {
    return blockContractCatalog.blocks[kind];
}

/** A subsystem can have any ID, even a primitive's. Its embedded graph decides what it is. */
export const blockKind = (data: {id: string; graph?: unknown}): string => data.graph ? 'module' : data.id;

function parameterValue(params: TParam[], id: string, fallback: unknown): unknown {
    return params.find(param => param.id === id)?.value ?? fallback;
}

/** Every declared parameter, with the catalog default for each one that the block omits. */
export const parameterValues = (params: TParam[], contract: BlockContract): Record<string, unknown> =>
    Object.fromEntries(Object.entries(contract.parameters).map(([id, spec]) => [id, parameterValue(params, id, spec.default)]));

export function describeTiming(value: TimingValue, params: TParam[], contract: BlockContract): string {
    if (value.kind === "fixed") return String(value.value);
    if (value.kind === "parameter") {
        const spec = contract.parameters[value.parameter];
        return String(parameterValue(params, value.parameter, spec?.default ?? "?"));
    }
    return value.kind;
}

export function contractSignalDescription(contract: BlockContract): string {
    return blockContractCatalog.signalProfiles[contract.signalProfile]?.description ?? contract.signalProfile;
}
