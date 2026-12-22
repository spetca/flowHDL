import { TNodeTitleProps } from "../../../types/TNodeTitleProps.ts";

export const NodeTitle = ({ name, latency }: TNodeTitleProps) => {
    return (
        <div
            className="absolute top-full left-1/2 -translate-x-1/2 text-center text-[var(--text)] text-xs whitespace-nowrap mt-1.5"
        >
            {name}
            {latency && <span className="ml-2 text-cyan" title={`Data delay of ${latency}. Count only enabled edges when the pipeline is stalled.`}>{latency}</span>}
        </div>
    );
};
