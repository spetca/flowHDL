/** Portable, inert artifacts. No script is executed when these files are opened. */
export function scriptRunFiles(script: string, module: unknown, response: Record<string, unknown>): Record<string, string> {
    const json = (value: unknown) => JSON.stringify(value, null, 2);
    const result = structuredClone(response);
    const files: Record<string, string> = {"sim.py": script, "design.ir.json": json(module)};
    const extractVcd = (record: Record<string, unknown>, name: string) => {
        const vcd = record.vcd as {format?: unknown; content?: unknown} | undefined;
        if (vcd !== undefined) {
            if (vcd.format !== "vcd" || typeof vcd.content !== "string") throw Error("Invalid script VCD.");
            files[name] = vcd.content;
            delete record.vcd;
            record.waveformFile = name;
        }
    };
    extractVcd(result, "run-1.vcd");
    if (Array.isArray(result.captures)) result.captures.forEach((capture, index) => {
        extractVcd(capture, `run-${index + 1}.vcd`);
    });
    files["results.json"] = json(result);
    files["console.txt"] = typeof result.console === "string" ? result.console : "";
    if (Array.isArray(result.plots) && result.plots.length) {
        files["plots.flowplot"] = json({format: "flow-plots", formatVersion: 1, plots: result.plots});
    }
    files["manifest.json"] = json({format: "flow-script-run", formatVersion: 1,
        createdAt: new Date().toISOString(), outcome: result.pass ? "completed" : result.failureKind ?? "execution",
        files: Object.keys(files), note: "HDL captures are read-only. External Python dependencies/files are not bundled."});
    return files;
}
