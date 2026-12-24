import {useEffect, useMemo, useState} from "react";
import type {TBatchResult} from "../../hooks/simulation/SimulationHooks.ts";
import {traceRow} from "../../lib/SimulationTrace.ts";

export type VectorPlayback = {
    batch: TBatchResult;
    index: number | null;
    liveClock: number;
    following: boolean;
    seek: (index: number | null) => void;
    close: () => void;
};

// The cursor is a view of a recording. It never restores or edits simulator state.
export function useVectorWaveform(batch: TBatchResult | null, visible: boolean, liveClock: number, inspectingEdge: boolean) {
    const [open, setOpen] = useState(false);
    const [selection, select] = useState<{batch:TBatchResult; index:number} | null>(null);
    const close = () => { setOpen(false); select(null); };
    useEffect(() => {
        if (!batch) setOpen(false);
        if (selection && selection.batch !== batch) select(null);
    }, [batch, selection]);

    const show = (recording: TBatchResult) => {
        setOpen(true);
        // A batch run starts at reset, independently of the interactive clock.
        select(recording.fromVector ? {batch:recording,index:0} : null);
    };
    const index = selection?.batch === batch ? selection.index : null;
    const playback: VectorPlayback | null = visible && open && batch?.clocks ? {
        batch, index, liveClock, close, following: !batch.fromVector && !inspectingEdge,
        seek: i => select(i === null ? null : {batch,index:Math.max(0,Math.min(batch.clocks - 1,i))}),
    } : null;
    const sample = useMemo(() => {
        if (!visible || !open || !batch || index === null) return null;
        return {
            signals: traceRow(batch.signals, index),
            interpreted: batch.interpreted ? traceRow(batch.interpreted, index) : null,
        };
    }, [visible, open, batch, index]);
    return {playback, show, sample};
}
