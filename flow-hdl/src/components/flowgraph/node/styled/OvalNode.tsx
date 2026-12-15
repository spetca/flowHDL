import { memo } from "react";
import Node from "../Node.tsx";
import { TNodeStyleProps } from "../../../../types/TNodeStyleProps.ts";
import { TNodeRenderProps } from "../../../../types/TReactFlowNode.ts";

const OvalNode = ({ options, styles }: { options: TNodeRenderProps; styles: TNodeStyleProps }) => {
    styles.shape.width = 120;
    styles.shape.height = 32;
    styles.shape.borderRadius = "2px";

    return <Node options={options} styles={styles} />;
};

export default memo(OvalNode);
