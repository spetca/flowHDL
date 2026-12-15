import { TFileMeta } from "../hooks/controls/FileManagerHooks.ts";
import { TTest } from "./TTest.ts";
import { TBatchResult } from "../hooks/simulation/SimulationHooks.ts";
import { TPlot } from "./TPlot.ts";

export type TCenterTab =
    | {id: string; kind: "saved-run"; label: string; path: string; run: import('../lib/SavedRun.ts').SavedRun}
    | {id: string; kind: "vcd"; label: string; content: string}
    | {id: string; kind: "capture"; label: string; captures: import("../lib/ScriptCapture.ts").ScriptCapture[]}
    | { id: "diagram"; kind: "diagram"; label: string }
    | { id: string; kind: "hdl"; label: string; file: TFileMeta; filePath?: string; readOnly?: boolean; dirty?: boolean }
    | { id: string; kind: "test"; label: string; test: TTest }
    | { id: string; kind: "waveform"; label: string; batchResult: TBatchResult }
    | { id: string; kind: "plot"; label: string; plots: TPlot[]; testName: string }
