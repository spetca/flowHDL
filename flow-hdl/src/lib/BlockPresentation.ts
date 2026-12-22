import type {IPort} from "../interfaces/IPort.ts";
import type {TModuleGraph} from "../types/TModuleConfig.ts";
import type {TParam} from "../types/TBlockProps.ts";
import type {BlockContract} from "./BlockContracts.ts";

const roles: Record<string, {input: string[]; output: string[]}> = {
    ram: {input: ["addr", "din", "wr_en"], output: ["dout"]},
    simpleDualRAM: {input: ["wr_addr", "din", "read_addr", "wr_en"], output: ["dout"]},
    dualRAM: {input: ["wr_addr", "din", "read_addr", "wr_en"], output: ["dout", "wr_dout"]},
    trueDualRAM: {input: ["addr_a", "din_a", "addr_b", "din_b", "wr_en_a", "wr_en_b"], output: ["dout_a", "dout_b", "collision"]},
    rom: {input: ["addr"], output: ["dout"]},
    realImagToComplex: {input: ["Real", "Imag"], output: ["Complex"]},
    complexToRealImag: {input: ["Complex"], output: ["Real", "Imag"]},
};
export const isGeneratedPortName = (name: string) => /^(?:din|dout)_\d+$/.test(name) || /^n_[0-9a-f]+__n_[0-9a-f]+(?:_\d+)?$/.test(name);

/** Display only: never rename handles, graph edges, or generated signal IDs. */
export function portDisplayName(kind: string, port: IPort, direction: "input" | "output", index: number, graph?: TModuleGraph): string {
    if (kind === "module" && graph && port.boundaryRef) {
        const boundary = graph.nodes.find(node => node.id === port.boundaryRef?.nodeId);
        if (boundary) return boundary.data.name;
    }
    if (port.name && !isGeneratedPortName(port.name) && !(port.name === port.id && /^we(?:_[ab])?$/.test(port.name))) return port.name;
    if (kind === "muxN") return port.id;
    const role = roles[kind]?.[direction][index];
    if (role) return role;
    if (port.id === "we") return "Write enable";
    if (port.id === "enable") return "Enable";
    if (port.id === "reset") return "Reset";
    if (port.id === "sel") return "Select";
    return "";
}

export function blockLatencyLabel(contract: BlockContract | undefined, params: TParam[]): string | undefined {
    if (!contract) return;
    const timing = contract.timing.latency;
    const value = timing.kind === "fixed" ? timing.value : timing.kind === "parameter"
        ? params.find(param => param.id === timing.parameter)?.value ?? contract.parameters[timing.parameter]?.default : undefined;
    return typeof value === "number" && Number.isInteger(value) && value > 0 ? `${value} clk` : undefined;
}

/** Only a linked snapshot retains the generator's timing guarantee. */
export function moduleLatencyLabel(data?: {
    graph?: TModuleGraph
    libraryLink?: {state: string, libraryId: string, generator?: {version: string}}
}): string | undefined {
    const link = data?.libraryLink;
    const delay = data?.graph?.dataLatency;
    if (link?.state !== 'linked' || delay === undefined || !Number.isSafeInteger(delay) || delay < 0) return;
    // The accumulator consumes tuning on the edge after the current phase is sampled.
    if (link.libraryId === 'flow.nco' && link.generator?.version === '2.0.0' && delay > 0)
        return `phase ${delay - 1} · tuning ${delay} clk`;
    const enabled = link.libraryId === 'flow.lms' || link.libraryId === 'flow.fft';
    return delay + (enabled ? ' enabled clk' : ' clk');
}
