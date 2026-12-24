import React from "react";
import {HandleType} from "reactflow";
import {NodePort} from "./NodePort.tsx";
import {IPort} from "../../../interfaces/IPort.ts";
import {portFormat} from "../../../lib/SignalType.ts";

export const NodePorts = ({port, type, hidePortName, labels, labeledLayout, anchorY}: { port: IPort[]; type: HandleType, hidePortName: boolean; labels: string[]; labeledLayout: boolean; anchorY: (index: number) => number }) => {
    return (
        <>
            {port.map((item, index) => (
                <NodePort
                    key={`${type}-${item.id}`}
                    handleId={item.id}
                    portName={labels[index] ?? ""}
                    labeledLayout={labeledLayout}
                    anchorY={anchorY(index)}
                    hidePortName={hidePortName}
                    format={portFormat(item)}
                    index={index}
                    type={type}
                />
            ))}
        </>
    );
};
