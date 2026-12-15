import React from "react";
import {HandleType} from "reactflow";
import {NodePort} from "./NodePort.tsx";
import {IPort} from "../../../interfaces/IPort.ts";

export const NodePorts = ({port, type, hidePortName, labels, labeledLayout, anchorY}: { port: IPort[]; type: HandleType, hidePortName: boolean; labels: string[]; labeledLayout: boolean; anchorY: (index: number) => number }) => {
    return (
        <>
            {port.map(({id, widthValue, signed, parallelization, dataType, fractionBits}, index) => (
                <NodePort
                    key={`${type}-${id}`}
                    handleId={id}
                    portName={labels[index] ?? ""}
                    labeledLayout={labeledLayout}
                    anchorY={anchorY(index)}
                    hidePortName={hidePortName}
                    signed={signed}
                    widthValue={widthValue}
                    parallelization={parallelization}
                    dataType={dataType ?? "int"}
                    fractionBits={fractionBits ?? 0}
                    index={index}
                    type={type}
                />
            ))}
        </>
    );
};
