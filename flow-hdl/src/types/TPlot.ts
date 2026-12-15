export type TPlotSeries = {
    label: string
    data: number[]
    x?: number[]  // explicit coordinates; omitted means sample index / legacy xrange
    color?: string
    seriesType?: "line" | "stem" | "scatter"  // overrides plot-level type for this series
}

export type TPlot = {
    type: "line" | "scatter" | "stem"
    title?: string
    xlabel?: string
    ylabel?: string
    xlim?: [number, number] // Visible bounds only; never rewrite sample coordinates.
    ylim?: [number, number]
    stemBase?: number | 'min'
    xrange?: [number, number]   // custom x-axis display range (e.g. [-0.5, 0.5] for FFT-shifted plots)
    series: TPlotSeries[]
    provenance?: string
    warning?: string
}
