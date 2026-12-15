import React, {useEffect, useRef} from "react";
import katex from "katex";

const LatexIcon = ({icon}: { icon: string }) => {
    const latexRef = useRef(null);

    useEffect(() => {
        if (latexRef.current && icon) {
            try {
                katex.render(icon, latexRef.current, {
                    throwOnError: false,
                    displayMode: true,
                    errorColor: "#FF0000",
                });
            } catch (error) {
                console.error("LaTeX rendering error:", error);
            }
        }
    }, [icon]);

    // If no icon specified in config, return null
    if (!icon) {
        return null;
    }

    return (
        <div
            ref={latexRef}
            className="text-gray-300 text-sm select-none"
        />
    );
};

export default LatexIcon;