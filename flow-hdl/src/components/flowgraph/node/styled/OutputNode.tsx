import {memo} from "react";
import {TNodeRenderProps} from "../../../../types/TReactFlowNode.ts";
import OvalNode from "./OvalNode.tsx";

const OutputNode = (options: TNodeRenderProps) => {
    const styles = {
        shape: {
            width: 120,
            height: 80,
        },
        hidePortName: true
    }

    return <OvalNode options={options} styles={styles}/>;
};

export default memo(OutputNode);
