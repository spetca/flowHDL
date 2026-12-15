import {memo} from "react";
import OvalNode from "./OvalNode.tsx";
import {TNodeRenderProps} from "../../../../types/TReactFlowNode.ts";

const InputNode = (options: TNodeRenderProps) => {
    const styles = {
        shape: {
            width: 120,
            height: 80,
        },
        hidePortName: true
    };

    return <OvalNode options={options} styles={styles}/>;
};

export default memo(InputNode);
