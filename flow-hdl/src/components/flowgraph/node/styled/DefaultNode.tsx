import {memo} from "react";
import RoundedBoxNode from "./RoundedBoxNode.tsx";
import {TNodeRenderProps} from "../../../../types/TReactFlowNode.ts";

const DefaultNode = (options: TNodeRenderProps) => {
    const styles = {
        shape: {
            width: 120,
            height: 70,
        }
    };

    return <RoundedBoxNode options={options} styles={styles}/>;
};

export default memo(DefaultNode);
