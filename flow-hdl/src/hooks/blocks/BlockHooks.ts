import { useEffect, useRef, useState } from "react";
import { TParam } from "../../types/TBlockProps.ts";
import { IPort } from "../../interfaces/IPort.ts";
import { emitter } from "../../events/Emitter.ts";
import { rebuildPorts } from "../../lib/PortRebuilder.ts";
import {deriveOutputs} from "../../lib/WidthPropagation.ts";
import {useGraphReadOnly} from "../../context/GraphReadOnlyContext.ts";
import {useReactFlow} from 'reactflow';
import {blockNameError} from '../../lib/BlockNames.ts';

export const BlockHooks = (nodeId: string, block: any) => {
    const readOnly = useGraphReadOnly();
    const {getNodes} = useReactFlow();
    const [name, setNameState] = useState<string>(block.name);
    const [inputPorts, setInputPortsState] = useState<IPort[]>(block.inputPorts ?? []);
    const [outputPorts, setOutputPortsState] = useState<IPort[]>(block.outputPorts ?? []);
    const [params, setParamsState] = useState<TParam[]>(block.params ?? []);

    // Refs to always have the latest values in the debounced emit
    const stateRef = useRef({ name, inputPorts, outputPorts, params });
    stateRef.current = { name, inputPorts, outputPorts, params };

    const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

    // Connections and undo can replace port data outside the inspector.
    useEffect(() => {
        setNameState(block.name);
        setInputPortsState(block.inputPorts ?? []);
        setOutputPortsState(block.outputPorts ?? []);
        setParamsState(block.params ?? []);
        if (debounceRef.current) clearTimeout(debounceRef.current);
    }, [block.name, block.inputPorts, block.outputPorts, block.params]);

    useEffect(() => () => {
        if (debounceRef.current) clearTimeout(debounceRef.current);
    }, []);

    const emit = (patch: { name?: string; inputPorts?: IPort[]; outputPorts?: IPort[]; params?: TParam[] }) => {
        if (readOnly) return;
        if (debounceRef.current) clearTimeout(debounceRef.current);
        debounceRef.current = setTimeout(() => {
            const error = blockNameError(patch.name ?? stateRef.current.name, getNodes(), nodeId);
            if (error) {
                emitter.emit('toast', {type: 'error', message: error});
                setNameState(block.name);
                return;
            }
            emitter.emit('block_update', {
                id: nodeId,
                data: {
                    ...block,
                    ...stateRef.current,
                    ...patch,
                },
            });
        }, 400);
    };

    return {
        name,
        setName: (val: string) => {
            setNameState(val);
            emit({ name: val });
        },

        inputPorts,
        setInputPort: (port: IPort) => {
            const next = inputPorts.map(p => p.id === port.id ? port : p);
            setInputPortsState(next);
            if (["realImagToComplex", "complexToRealImag", "lanePack", "laneUnpack"].includes(block.id)) {
                const shapes = deriveOutputs(block.id, next, outputPorts.length);
                const outputs = outputPorts.map((p, i) => shapes[i] ? {...p, ...shapes[i]} : p);
                setOutputPortsState(outputs);
                emit({inputPorts: next, outputPorts: outputs});
            } else {
                emit({ inputPorts: next });
            }
        },

        outputPorts,
        setOutputPort: (port: IPort) => {
            const next = outputPorts.map(p => p.id === port.id ? port : p);
            setOutputPortsState(next);
            emit({ outputPorts: next });
        },

        params,
        setParam: (param: TParam) => {
            const next = params.some(p => p.id === param.id)
                ? params.map(p => p.id === param.id ? param : p) : [...params, param];
            setParamsState(next);
            const rebuilt = rebuildPorts(block.id, next, inputPorts, outputPorts);
            if (rebuilt) {
                if (block.id === "lanePack" || block.id === "laneUnpack") {
                    const outputs = rebuilt.outputPorts ?? outputPorts;
                    const shapes = deriveOutputs(block.id, rebuilt.inputPorts ?? inputPorts, outputs.length);
                    rebuilt.outputPorts = outputs.map((p, i) => shapes[i] ? {...p, ...shapes[i]} : p);
                }
                const removedInputIds = rebuilt.inputPorts
                    ? inputPorts.filter(port => !rebuilt.inputPorts!.some(nextPort => nextPort.id === port.id)).map(port => port.id)
                    : [];
                const removedOutputIds = rebuilt.outputPorts
                    ? outputPorts.filter(port => !rebuilt.outputPorts!.some(nextPort => nextPort.id === port.id)).map(port => port.id)
                    : [];
                if (rebuilt.inputPorts) setInputPortsState(rebuilt.inputPorts);
                if (rebuilt.outputPorts) setOutputPortsState(rebuilt.outputPorts);
                if (removedInputIds.length || removedOutputIds.length) {
                    emitter.emit('block_ports_removed', {
                        id: nodeId,
                        inputPortIds: removedInputIds,
                        outputPortIds: removedOutputIds,
                    });
                }
                emit({ params: next, ...rebuilt });
            } else {
                emit({ params: next });
            }
        },
    };
};
