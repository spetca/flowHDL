import type {IPort} from "../interfaces/IPort.ts";
import type {TParam} from "../types/TBlockProps.ts";
import {getBlockContract, parameterValues, type PortCount} from "./BlockContracts.ts";
import {isRAM, ramInputPorts} from "./MemoryConfiguration.ts";
import {orderedPorts} from "./PortOrder.ts";
import {primitiveCatalog} from "./PrimitiveCatalog.ts";
import {signalOf} from "./SignalType.ts";

const CONTROL_DESCRIPTIONS: Record<string, string> = {
    enable: "Clock enable; low holds the stored values",
    reset: "Synchronous active-high local reset",
};

/**
 * The ports of a block after a parameter changed, or null if its parameters do not affect its ports.
 *
 * The catalog states which parameter counts the data ports, and which one adds a control input. A port that stays
 * keeps its format. A new one starts like the last port of its side in the library.
 */
export const rebuildPorts = (
    blockId: string,
    params: TParam[],
    currentInputPorts: IPort[],
    currentOutputPorts: IPort[],
): {inputPorts?: IPort[]; outputPorts?: IPort[]} | null => {
    const contract = getBlockContract(blockId);
    if (!contract) return null;
    if (isRAM(blockId)) return {inputPorts: ramInputPorts(blockId, params, currentInputPorts)};
    const {dataInputs, dataOutputs, controlInputs} = contract.interface;
    const values = parameterValues(params, contract);

    const counted = (stated: PortCount | undefined, current: IPort[], prefix: string, side: "inputPorts" | "outputPorts") => {
        if (typeof stated !== "object") return null;
        const {minimum = 1, maximum = 1} = contract.parameters[stated.parameter];
        const count = Math.max(minimum, Math.min(maximum, Math.round(Number(values[stated.parameter])) || minimum));
        const library = new (primitiveCatalog.get(blockId)!)()[side];
        return Array.from({length: count}, (_, i) => {
            const id = `${prefix}_${i}`;
            return current.find(port => port.id === id) ?? library.find(port => port.id === id)
                ?? {...library[library.length - 1], id, name: id, description: `${side === "inputPorts" ? "Input" : "Output"} ${i}`};
        });
    };

    const controls = Object.entries(controlInputs);
    const data = counted(dataInputs, currentInputPorts, "din", "inputPorts");
    const outputPorts = counted(dataOutputs, currentOutputPorts, "dout", "outputPorts");
    if (!data && !controls.some(([, {presentWhen}]) => presentWhen)) return outputPorts && {outputPorts};

    const present = controls.filter(([, {presentWhen}]) => !presentWhen || values[presentWhen] === true).map(([id, spec]): IPort => {
        const current = currentInputPorts.find(port => port.id === id);
        // A selector has exactly the bits that its number of inputs needs.
        const widthValue = id === "sel" && data ? Math.ceil(Math.log2(data.length)) : spec.minimumWidth;
        if (current && !(id === "sel" && data)) return current;
        return {id, name: id, description: CONTROL_DESCRIPTIONS[id] ?? "", minWidth: spec.minimumWidth, maxWidth: spec.maximumWidth,
            ...current, signal: signalOf({widthValue, signed: spec.signed})};
    });
    const inputPorts = orderedPorts({id: blockId}, [...(data ?? currentInputPorts.filter(port => !(port.id in controlInputs))), ...present]);
    return {inputPorts, ...(outputPorts && {outputPorts})};
};
