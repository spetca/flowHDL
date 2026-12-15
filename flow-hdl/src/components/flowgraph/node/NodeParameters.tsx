import { TParam } from "../../../types/TBlockProps.ts";
import {useEdgeDisplay} from "../../../context/EdgeDisplayContext.tsx";
import {parameterSummary} from "../../../lib/NodeLayout.ts";

export const NodeParameters = ({ params }: { params: TParam[] }) => {
    const {showParams} = useEdgeDisplay();
    if (!showParams || params.length === 0) {
        return null;
    }

    return (
        <div className="absolute left-2 right-2 bottom-1 border-t border-border pt-1 font-mono text-[var(--muted)]" style={{fontSize:10, lineHeight:'14px'}}>
            {parameterSummary(params).map((param,i) => <div key={i} className="truncate" title={param.full}>{param.label}</div>)}
        </div>
    );
};
