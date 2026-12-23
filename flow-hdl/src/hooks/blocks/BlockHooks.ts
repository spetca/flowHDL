import { useEffect, useState } from "react";
import type {Block} from "../../containers/Block.ts";
import type {TNodeUpdatePayload} from "../../types/TNodeUpdatePayload.ts";
import { TParam } from "../../types/TBlockProps.ts";
import { IPort } from "../../interfaces/IPort.ts";
import { emitter } from "../../events/Emitter.ts";
import { rebuildPorts } from "../../lib/PortRebuilder.ts";
import {deriveOutputs} from "../../lib/WidthPropagation.ts";
import {useGraphReadOnly} from "../../context/GraphReadOnlyContext.ts";
import {useReactFlow} from 'reactflow';
import {blockNameError} from '../../lib/BlockNames.ts';

export const BlockHooks = (nodeId: string, block: Block) => {
    const readOnly = useGraphReadOnly();
    const {getNodes} = useReactFlow();
    const inputPorts = block.inputPorts ?? [];
    const outputPorts = block.outputPorts ?? [];
    const params = block.params ?? [];
    const [draft, setDraft] = useState<string | null>(null);

    // Only an invalid intermediate name remains local. All valid changes are
    // immediately visible to undo, save, drill-out and simulation.
    useEffect(() => { setDraft(null); }, [block.name]);
    useEffect(() => {
        if (draft === null) return;
        const timer = setTimeout(() => {
            const error = blockNameError(draft, getNodes(), nodeId);
            if (error) emitter.emit("toast", {type: "error", message: error});
            setDraft(null);
        }, 400);
        return () => clearTimeout(timer);
    }, [draft, getNodes, nodeId]);

    const emit = (patch: TNodeUpdatePayload["patch"]) => {
        if (!readOnly) emitter.emit("block_update", {id: nodeId, patch});
    };

    return {
        name: draft ?? block.name,
        setName: (val: string) => {
            if (blockNameError(val, getNodes(), nodeId)) return setDraft(val);
            setDraft(null);
            if (val !== block.name) emit({name: val});
        },

        inputPorts,
        setInputPort: (port: IPort) => {
            const next = inputPorts.map(p => p.id === port.id ? port : p);
            if (["realImagToComplex", "complexToRealImag", "lanePack", "laneUnpack"].includes(block.id)) {
                const shapes = deriveOutputs(block.id, next, outputPorts.length);
                const outputs = outputPorts.map((p, i) => shapes[i] ? {...p, ...shapes[i]} : p);
                emit({inputPorts: next, outputPorts: outputs});
            } else {
                emit({ inputPorts: next });
            }
        },

        outputPorts,
        setOutputPort: (port: IPort) => {
            const next = outputPorts.map(p => p.id === port.id ? port : p);
            emit({ outputPorts: next });
        },

        params,
        setParam: (param: TParam) => {
            const next = params.some(p => p.id === param.id)
                ? params.map(p => p.id === param.id ? param : p) : [...params, param];
            const rebuilt = rebuildPorts(block.id, next, inputPorts, outputPorts);
            if (rebuilt) {
                if (block.id === "lanePack" || block.id === "laneUnpack") {
                    const outputs = rebuilt.outputPorts ?? outputPorts;
                    const shapes = deriveOutputs(block.id, rebuilt.inputPorts ?? inputPorts, outputs.length);
                    rebuilt.outputPorts = outputs.map((p, i) => shapes[i] ? {...p, ...shapes[i]} : p);
                }
                emit({ params: next, ...rebuilt });
            } else {
                emit({ params: next });
            }
        },
    };
};
