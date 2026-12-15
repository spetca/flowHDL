import {memo} from "react";
import Node from "../Node.tsx";
import {TNodeStyleProps} from "../../../../types/TNodeStyleProps.ts";
import {TNodeRenderProps} from "../../../../types/TReactFlowNode.ts";

const RoundedBoxNode = ({
                            options,
                            styles,
                        }: {
    options: TNodeRenderProps;
    styles: TNodeStyleProps;
}) => {
    styles.shape.borderRadius = "3px";

    return <Node options={options} styles={styles}/>;
};

export default memo(RoundedBoxNode);
