import type {Edge} from "reactflow";
import type {Connection} from "@reactflow/core/dist/esm/types/general";
import type {IPort} from "../interfaces/IPort.ts";
import Result from "./Result.ts";
import {emitter} from "../events/Emitter.ts";

export const validateWidthValue = (sourcePort: IPort, targetPort: IPort): Result => {
    const result = new Result();

    if (sourcePort.widthValue !== targetPort.widthValue) {
        result.fail(`Port widths don't match (${sourcePort.name}: ${sourcePort.widthValue}) != (${targetPort.name}: ${targetPort.widthValue})`);
    }

    return result;
}

export const validateSigned = (sourcePort: IPort, targetPort: IPort): Result => {
    const result = new Result();

    if (sourcePort.signed !== targetPort.signed) {
        result.fail(`Port signs don't match (${sourcePort.name}: ${sourcePort.signed}) != (${targetPort.name}: ${targetPort.signed})`);
    }

    return result;
}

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

    const widthResult = validateWidthValue(sourcePort, targetPort);
    result.combine(widthResult);
    const signedResult = validateSigned(sourcePort, targetPort);
    result.combine(signedResult);

    if ((sourcePort.fractionBits ?? 0) !== (targetPort.fractionBits ?? 0)) {
        result.fail("Fractional widths don't match");
    }

    if ((sourcePort.parallelization ?? 1) !== (targetPort.parallelization ?? 1)) {
        result.fail(`Parallelization mismatch (${sourcePort.name}: ×${sourcePort.parallelization ?? 1}) != (${targetPort.name}: ×${targetPort.parallelization ?? 1})`);
    }

    if ((sourcePort.dataType ?? "int") !== (targetPort.dataType ?? "int")) {
        result.fail(`Type mismatch (${sourcePort.name}: ${sourcePort.dataType ?? "int"}) != (${targetPort.name}: ${targetPort.dataType ?? "int"})`);
    }

    return result;
}
