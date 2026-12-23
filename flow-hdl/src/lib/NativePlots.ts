import type {TPlot} from "../types/TPlot.ts";
import type {TBatchResult} from "../hooks/simulation/SimulationHooks.ts";

/** Bounded plot-only data: never executable code or an alternative simulation. */
export function validatePlot(value: unknown): TPlot {
    const plot = value as TPlot;
    if (!plot || !["line", "stem", "scatter"].includes(plot.type) || !Array.isArray(plot.series)
        || !plot.series.length || plot.series.length > 32) throw Error("Plot requires 1–32 series and a supported chart type.");
    for (const key of ["title", "xlabel", "ylabel", "provenance", "warning"] as const) {
        if (plot[key] !== undefined && (typeof plot[key] !== "string" || plot[key]!.length > 2000)) throw Error(`Invalid plot ${key}.`);
    }
    if (plot.xrange && (!Array.isArray(plot.xrange) || plot.xrange.length !== 2 || !plot.xrange.every(Number.isFinite)
        || plot.xrange[1] <= plot.xrange[0])) throw Error("Invalid X range.");
    for (const key of ['xlim', 'ylim'] as const) {
        const bounds = plot[key];
        if (bounds !== undefined && (!Array.isArray(bounds) || bounds.length !== 2
            || !bounds.every(v => Number.isFinite(v) && Math.abs(v) <= Number.MAX_VALUE / 4)
            || bounds[0] >= bounds[1])) throw Error(`Invalid ${key}.`);
    }
    if (plot.stemBase !== undefined && plot.stemBase !== 'min'
        && (typeof plot.stemBase !== 'number' || !Number.isFinite(plot.stemBase)
            || Math.abs(plot.stemBase) > Number.MAX_VALUE / 4)) throw Error('Invalid stem baseline.');
    let count = 0;
    for (const series of plot.series) {
        if (!series || typeof series.label !== "string" || !Array.isArray(series.data) || !series.data.length
            || !series.data.every(Number.isFinite)) throw Error("Plot series require a label and finite nonempty numeric data.");
        if (series.x !== undefined && (!Array.isArray(series.x) || series.x.length !== series.data.length || !series.x.every(Number.isFinite))) throw Error("X and Y must have equal lengths and finite values.");
        if (series.seriesType !== undefined && !["line", "stem", "scatter"].includes(series.seriesType)) throw Error("Invalid series type.");
        if (series.data.some(value => Math.abs(value) > Number.MAX_VALUE / 4) || series.x?.some(value => Math.abs(value) > Number.MAX_VALUE / 4)) throw Error("Plot coordinates are too large for the display range.");
        count += series.data.length;
    }
    if (count > 100000) throw Error("Plot exceeds 100,000 points; select a smaller capture interval.");
    return plot;
}

export function plotCoordinates(plot: TPlot): number[][] {
    const maxIndex = Math.max(...plot.series.map(series => series.data.length - 1));
    return plot.series.map(series => series.x ?? series.data.map((_, index) => plot.xrange
        ? plot.xrange[0] + (maxIndex ? index / maxIndex : 0) * (plot.xrange[1] - plot.xrange[0]) : index));
}

export function nearestSample(values: number[], value: number): number {
    return values.reduce((best, current, index) => Math.abs(current - value) < Math.abs(values[best] - value) ? index : best, 0);
}

export function plotDomains(plot: TPlot) {
    const extent = (arrays: number[][]) => arrays.reduce((bounds, array) => array.reduce(
        (range, value) => ({min: Math.min(range.min, value), max: Math.max(range.max, value)}), bounds),
        {min: Infinity, max: -Infinity});
    const x = extent(plotCoordinates(plot));
    const y = extent(plot.series.map(series => series.data));
    const pad = (y.max - y.min) * 0.08 || 1;
    return {
        x: plot.xlim ? {min: plot.xlim[0], max: plot.xlim[1]} : x,
        y: plot.ylim ? {min: plot.ylim[0], max: plot.ylim[1]} : {min: y.min-pad, max: y.max+pad},
    };
}

export function stemBaseline(plot: TPlot, domain: {min: number; max: number}) {
    return Math.max(domain.min, Math.min(domain.max, plot.stemBase === 'min' ? domain.min : plot.stemBase ?? 0));
}

export function parsePlotDocument(text: string): TPlot[] {
    const document = JSON.parse(text);
    if (document?.format !== "flow-plots" || document.formatVersion !== 1 || !Array.isArray(document.plots)
        || !document.plots.length || document.plots.length > 16) throw Error("Expected a version 1 Flow plot document with 1–16 plots.");
    return document.plots.map(validatePlot);
}

export function plotCapturedProbes(result: TBatchResult, selected: string[], units: "raw" | "signal"): TPlot {
    if (!selected.length) throw Error("Select one or more recorded probes to plot.");
    const manifest = result.probeManifest ?? [];
    let approximate = false;
    const series = selected.map(id => {
        const probe = manifest.find(entry => entry.id === id);
        if (!probe) throw Error("Selected probe is not in this capture. Run again or select a recorded probe.");
        const data = result.probeValues?.[id] ?? result.signals[probe.runtimeName];
        if (!data?.length) throw Error(`No captured samples for ${probe.runtimeName}.`);
        if (data.some(value => !Number.isSafeInteger(Number(value)))) approximate = true;
        const scalar = probe.signal?.type.scalar;
        if (units === "signal" && !scalar) throw Error("Signal format unavailable; choose raw units.");
        const scale = units === "signal" && scalar?.kind === "fixed" ? 2 ** scalar.fractionWidth : 1;
        return {label: probe.runtimeName, data: data.map(value => Number(value) / scale),
            x: data.map((_, index) => index + (result.firstSample ?? 0) + (result.sequential && result.samplePhase !== "pre_edge" ? 1 : 0))};
    });
    return validatePlot({type: "line", title: "Captured hardware signals", xlabel: result.sequential && result.samplePhase !== "pre_edge" ? "Clock edge (post-edge)" : "Sample index",
        ylabel: units === "raw" ? "Raw integer" : "Signal value", series,
        provenance: "Captured HDL run · snapshot, not live graph state",
        ...(approximate ? {warning: "Plot coordinates are approximate. The recorded integer samples remain exact."} : {})});
}
