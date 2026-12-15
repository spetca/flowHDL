import React from "react";

export type TNodeStyleProps = {
    shape: React.CSSProperties
    hidePortName?: boolean // really only set to hide port label on input and output ports
}