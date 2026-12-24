import type {Edge} from "reactflow";
import type {Connection} from "@reactflow/core/dist/esm/types/general";
import type {IPort, PortFormat} from "../interfaces/IPort.ts";
import {portFormat} from "./SignalType.ts";
import Result from "./Result.ts";
import {emitter} from "../events/Emitter.ts";

export const isPortAvailable = (edges: Edge[], connection: Connection) => {
    const existingConnection = edges.find(
        (e) => e.target === connection.target && e.targetHandle === connection.targetHandle
    );

    if (existingConnection) {
        emitter.emit("toast", {message: "This port is already connected!", type: "warning"});
    }

    return !existingConnection;
}

// Given a source and target node, validates the provided connection between the two.
export const validateEdge = (sourcePort: IPort | undefined, targetPort: IPort | undefined) => {
    const result = new Result();

    if (!sourcePort || !targetPort) {
        result.fail("Unable to validate edge, one of the provided ports is null.");
        return result;
    }

    const source = portFormat(sourcePort), target = portFormat(targetPort);
    const compare = (key: keyof PortFormat, problem: string, show: (value: unknown) => string = String) => {
        if (source[key] !== target[key]) {
            result.fail(`${problem} (${sourcePort.name}: ${show(source[key])}) != (${targetPort.name}: ${show(target[key])})`);
        }
    };
    compare("widthValue", "Port widths don't match");
    compare("signed", "Port signs don't match");
    compare("fractionBits", "Fractional widths don't match");
    compare("parallelization", "Parallelization mismatch", value => `×${value}`);
    compare("dataType", "Type mismatch");

    return result;
}
