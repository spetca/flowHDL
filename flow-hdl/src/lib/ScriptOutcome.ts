export function scriptOutcome(status: "idle" | "running" | "pass" | "fail" | "error" | "stopped") {
    switch (status) {
        case "idle": return {label: "Not run", detail: "Run this script to simulate, analyze or check your design."};
        case "stopped": return {label: "Stopped", detail: "You stopped this run before it finished."};
        case "running": return {label: "Running", detail: "Executing Python and any requested hardware runs."};
        case "pass": return {label: "Completed", detail: "No uncaught errors. Any assertions that executed passed; this alone does not verify the design."};
        case "fail": return {label: "Assertion failed", detail: "A requested check failed. See the assertion and traceback below."};
        case "error": return {label: "Execution error", detail: "The script could not finish. See the Python, simulation or execution error below."};
    }
}
