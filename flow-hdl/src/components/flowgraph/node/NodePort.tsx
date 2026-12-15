import React from "react";
import { Handle, HandleType, Position } from "reactflow";
import { TDataType } from "../../../interfaces/IPort.ts";
import { formatPortType } from "../../../lib/PortType.ts";
import { useEdgeDisplay } from "../../../context/EdgeDisplayContext.tsx";

type TNodePortProps = {
    handleId: string;    // ReactFlow Handle id (may differ from display label when expanded)
    portName: string;    // display label inside node body
    hidePortName?: boolean
    signed: boolean;
    widthValue: number;
    parallelization: number;
    dataType: TDataType;
    fractionBits: number;
    index: number;
    labeledLayout?: boolean;
    anchorY?: number;
    type: HandleType;
}

export const NodePort = ({
    handleId,
    portName,
    hidePortName,
    signed,
    widthValue,
    parallelization,
    dataType,
    fractionBits,
    index,
    labeledLayout,
    anchorY,
    type
}: TNodePortProps) => {
    const { showTypes, showPara } = useEdgeDisplay();

    const position = anchorY ?? (labeledLayout ? 50 + index * 40 : 20 + index * 20);
    const isInput = type === "target";
    const side = isInput ? "left" : "right";

    const typeLabel = formatPortType({ dataType, widthValue, signed, fractionBits, parallelization });
    // Para badge: only show if para > 1 and showPara is on
    const showParaBadge = showPara && !showTypes && parallelization > 1;

    return (
        <div
            className={`absolute ${side}-0 transform -translate-y-1/2 flex items-center ${isInput ? "" : "flex-row-reverse"}`}
            style={{ top: position, maxWidth: "46%", zIndex: 1 }}
            title={`${portName || (isInput ? "Input" : "Output")} · ${typeLabel} · handle ${handleId}`}
        >
            {/* Port name + type — inside the block */}
            {!hidePortName && (
                <div className={`flex flex-col min-w-0 ${isInput ? "ml-2 items-start" : "mr-2 items-end"}`}>
                    {portName && <span className="text-xs leading-4 text-[var(--text)] max-w-full truncate">{portName}</span>}
                    {showTypes && (
                        <span className="node-port-type font-mono leading-3 text-cyan max-w-full truncate" style={{fontSize: 9}}>{typeLabel}</span>
                    )}
                    {showParaBadge && (
                        <span className="text-xs font-mono leading-4 text-cyan">×{parallelization}</span>
                    )}
                </div>
            )}

            {/* Handle nub */}
            <Handle
                type={type}
                position={isInput ? Position.Left : Position.Right}
                id={handleId}
                className="!w-2 !h-2 !rounded-none !bg-[var(--border)] !border !border-[#5a6878] hover:!bg-cyan hover:!border-cyan shadow-sm transition-all"
                style={{ [side]: 0, transform: `translate(${isInput ? '-50%' : '50%'}, -50%)` }}
            />
        </div>
    );
};
