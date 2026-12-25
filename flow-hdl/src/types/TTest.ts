import { TPlot } from "./TPlot.ts"

export type TTest = {
    id: string
    name: string
    script: string
    status: "idle" | "running" | "pass" | "fail" | "error" | "stopped"
    clocks: number | null
    errorMsg: string | null
    metadata: Record<string, any> | null
    plots: TPlot[] | null
    quiet: boolean
    console?: string
    runFiles?: Record<string, string>
    meta?: import("../lib/TestMeta.ts").TestMeta
    savedRunPath?: string
    storageError?: string
    failureKind?: "assertion" | "execution"
    captures?: import("../lib/ScriptCapture.ts").ScriptCapture[]
    sweep?: import("../lib/Sweep.ts").SweepResult
}
