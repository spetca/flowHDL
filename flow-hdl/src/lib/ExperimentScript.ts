import {sampleText,vectorLength,type SimulationInput} from "./SimulationInputs.ts";

export const SCRIPT_DIRECTIVE = "# flow:script-v1";
export const isExperimentScript = (script: string) => script.split(/\r?\n/, 1)[0] === SCRIPT_DIRECTIVE;

/** Source directive persists through the existing project script round-trip. */
export function experimentStarter(inputs: SimulationInput[], vectors?:Record<string,number[]>): string {
    const groups = new Map<string,SimulationInput[]>();
    for (const input of inputs) {
        const name = input.label.replace(/ \[lane \d+\]$/, "");
        groups.set(name,[...groups.get(name) ?? [],input]);
    }
    const count = vectors ? vectorLength(vectors) : 4;
    if (count * inputs.length > 100000) throw Error("Use shorter vectors to create a script (100,000 input samples maximum).");
    const fields = [...groups].map(([name,lanes]) => {
        const samples=Array.from({length:count},(_,i)=>{
            const values=lanes.map(input=>vectors ? sampleText(input,vectors,i) : "0");
            return values.length===1 ? values[0] : "["+values.join(",")+"]";
        });
        return `    ${JSON.stringify(name)}: [${samples.join(",")}],`;
    });
    return `${SCRIPT_DIRECTIVE}\n# Edit the input arrays below. Each row drives one clock or sample.\n# Run only trusted Python. Flow simulates the current graph directly.\n\nrun = sim.simulate({\n${fields.join("\n")}\n}, units="raw"${inputs.length ? "" : ", clocks=4"})\n\nfor channel in run.channels:\n    if channel["role"] == "output":\n        plot(run[channel["id"]], title=channel["name"])\n\nprint(f"Completed {run.clocks} hardware samples")\n`;
}
