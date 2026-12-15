import React, { useId, useRef, useState } from "react"
import { TPlot } from "../../types/TPlot.ts"

import {nearestSample, plotCoordinates, plotDomains, stemBaseline, validatePlot} from "../../lib/NativePlots.ts"

const PALETTE = ["var(--accent)", "#10b981", "#f59e0b", "#ef4444", "#8b5cf6", "#f97316", "#ec4899", "#3b82f6"]



function lerp(v: number, inMin: number, inMax: number, outMin: number, outMax: number): number {
    if (inMax === inMin) return (outMin + outMax) / 2
    return outMin + ((v - inMin) / (inMax - inMin)) * (outMax - outMin)
}

function niceTickStep(range: number, targetTicks: number): number {
    const rough = range / targetTicks
    const magnitude = Math.pow(10, Math.floor(Math.log10(rough)))
    const normalized = rough / magnitude
    const nice = normalized < 1.5 ? 1 : normalized < 3.5 ? 2 : normalized < 7.5 ? 5 : 10
    return nice * magnitude
}

function axisTicks(min: number, max: number, count = 5): number[] {
    if (min === max) return [min]
    const step = niceTickStep(max - min, count)
    if (!Number.isFinite(step) || step <= 0) return [min, max]
    const start = Math.ceil(min / step) * step
    const ticks: number[] = []
    for (let v = start; v <= max + step * 0.001 && ticks.length < 100; v += step) {
        ticks.push(parseFloat(v.toPrecision(10)))
    }
    return ticks
}

function formatTick(v: number): string {
    if (Math.abs(v) >= 1e5 || (Math.abs(v) < 0.01 && v !== 0)) return v.toExponential(1)
    const s = v.toPrecision(4)
    return parseFloat(s).toString()
}

type ChartProps = { plot: TPlot; width: number; height: number }

const Chart = ({ plot, width, height }: ChartProps) => {
    const clipId = useId()
    const [hoveredSeries, setHoveredSeries] = useState<number | null>(null)
    const [cursor, setCursor] = useState<{ x: number; value: number } | null>(null)
    const svgRef = useRef<SVGSVGElement>(null)


    const coordinates = plotCoordinates(plot)
    const {x: xDomain, y: yDomain} = plotDomains(plot)
    const yTicks = axisTicks(yDomain.min, yDomain.max, 5)
    const labelWidth = Math.max(4,...yTicks.map(v=>formatTick(v).length))*8
    const MARGIN = {top:24, right:38, bottom:44, left:labelWidth+(plot.ylabel ? 34 : 12)}
    const innerW = width - MARGIN.left - MARGIN.right
    const innerH = height - MARGIN.top - MARGIN.bottom
    const px = (x: number) => lerp(x, xDomain.min, xDomain.max, 0, innerW)
    const py = (y: number) => lerp(y, yDomain.min, yDomain.max, innerH, 0)
    const buildPath = (data: number[], seriesIndex: number) => data.map((v, i) =>
        `${i === 0 ? "M" : "L"} ${px(coordinates[seriesIndex][i]).toFixed(1)} ${py(v).toFixed(1)}`).join(" ")
    const formatXLabel = formatTick
    const discrete = /^(clock edge|sample index)/i.test(plot.xlabel ?? "") && coordinates.every(xs=>xs.every(Number.isInteger))
    const xTicks = axisTicks(xDomain.min, xDomain.max, Math.max(2,Math.min(8,Math.floor(innerW/85))))
        .filter(x=>!discrete || Number.isInteger(x))
    const sampleIndex = (seriesIndex: number) => nearestSample(coordinates[seriesIndex], cursor!.value)
    const onMouseMove = (e: React.MouseEvent<SVGSVGElement>) => {
        const rect = svgRef.current?.getBoundingClientRect()
        if (!rect) return
        const x = Math.max(0, Math.min(innerW, e.clientX - rect.left - MARGIN.left))
        setCursor({x, value: lerp(x, 0, innerW, xDomain.min, xDomain.max)})
    }

    return (
        <svg
            role="img" aria-label={`${plot.title ?? "Signal plot"}: ${plot.xlabel ?? "X"}, ${plot.ylabel ?? "Y"}`}
            ref={svgRef}
            width={width}
            height={height}
            onMouseMove={onMouseMove}
            onMouseLeave={() => setCursor(null)}
            className="overflow-visible"
        >
            <defs>
                <clipPath id={clipId}>
                    <rect x={0} y={0} width={innerW} height={innerH} />
                </clipPath>
            </defs>
            <g transform={`translate(${MARGIN.left},${MARGIN.top})`}>
                {/* Grid lines */}
                {yTicks.map(v => (
                    <line key={v} x1={0} y1={py(v)} x2={innerW} y2={py(v)} stroke="var(--grid)" strokeWidth={1} />
                ))}
                {xTicks.map(v => (
                    <line key={v} x1={px(v)} y1={0} x2={px(v)} y2={innerH} stroke="var(--grid)" strokeWidth={1} />
                ))}

                {/* Axes */}
                <line x1={0} y1={0} x2={0} y2={innerH} stroke="var(--border)" strokeWidth={1} />
                <line x1={0} y1={innerH} x2={innerW} y2={innerH} stroke="var(--border)" strokeWidth={1} />

                {/* X tick labels */}
                {xTicks.map(v => (
                    <text key={v} x={px(v)} y={innerH + 16} textAnchor="middle" fill="var(--muted)" fontSize={12} fontFamily="monospace">
                        {formatXLabel(v)}
                    </text>
                ))}

                {/* Y tick labels */}
                {yTicks.map(v => (
                    <text key={v} x={-6} y={py(v) + 3} textAnchor="end" fill="var(--muted)" fontSize={12} fontFamily="monospace">
                        {formatTick(v)}
                    </text>
                ))}

                {/* Axis labels */}
                {plot.xlabel && (
                    <text x={innerW / 2} y={innerH + 30} textAnchor="middle" fill="var(--muted)" fontSize={12} fontFamily="monospace">
                        {plot.xlabel}
                    </text>
                )}
                {plot.ylabel && (
                    <text
                        x={-innerH / 2}
                        y={12-MARGIN.left}
                        textAnchor="middle"
                        fill="var(--muted)"
                        fontSize={12}
                        fontFamily="monospace"
                        transform="rotate(-90)"
                    >
                        {plot.ylabel}
                    </text>
                )}

                {/* Series */}
                <g clipPath={`url(#${clipId})`}>
                    {plot.series.map((s, i) => {
                        const color = s.color ?? PALETTE[i % PALETTE.length]
                        const faded = hoveredSeries !== null && hoveredSeries !== i
                        const effectiveType = s.seriesType ?? plot.type

                        if (effectiveType === "stem") {
                            // Spectra can anchor at the visible floor instead of zero dB.
                            return (
                                <g key={i}>
                                    {s.data.map((v, j) => (
                                        <g key={j}>
                                            <line
                                                x1={px(coordinates[i][j])} y1={py(stemBaseline(plot, yDomain))}
                                                x2={px(coordinates[i][j])} y2={py(v)}
                                                stroke={color} strokeWidth={1}
                                                opacity={faded ? 0.15 : 0.8}
                                            />
                                            <circle
                                                cx={px(coordinates[i][j])} cy={py(v)} r={1.5}
                                                fill={color}
                                                opacity={faded ? 0.15 : 0.9}
                                            />
                                        </g>
                                    ))}
                                </g>
                            )
                        }

                        if (effectiveType === "scatter") {
                            return (
                                <g key={i}>
                                    {s.data.map((v, j) => (
                                        <circle key={j} cx={px(coordinates[i][j])} cy={py(v)} r={2} fill={color} opacity={faded ? 0.2 : 0.8} />
                                    ))}
                                </g>
                            )
                        }

                        // Mark discrete samples, including a single clock with no line segment.
                        return <g key={i}>
                            <path
                                d={buildPath(s.data, i)}
                                fill="none"
                                stroke={color}
                                strokeWidth={1.5}
                                opacity={faded ? 0.2 : 1}
                                strokeLinejoin="round"
                                strokeLinecap="round"
                            />
                            {s.data.length<=Math.max(1,innerW/22) && s.data.map((v,j)=>
                                <circle key={j} cx={px(coordinates[i][j])} cy={py(v)} r={3} fill={color} opacity={faded ? 0.2 : 1}/>)}
                        </g>
                    })}
                </g>

                {/* Cursor */}
                {cursor && (
                    <>
                        <line x1={cursor.x} y1={0} x2={cursor.x} y2={innerH} stroke="var(--muted)" strokeWidth={1} strokeDasharray="3 3" />
                        {plot.series.map((s, i) => {
                            const v = s.data[sampleIndex(i)]
                            if (v === undefined) return null
                            const color = s.color ?? PALETTE[i % PALETTE.length]
                            return <circle key={i} cx={px(coordinates[i][sampleIndex(i)])} cy={py(v)} r={3} fill={color} stroke="var(--surface)" strokeWidth={1.5} />
                        })}
                        <g transform={`translate(${Math.min(cursor.x + 8, innerW - 248)}, 4)`}>
                            <rect x={0} y={0} width={240} height={(plot.series.length + 1) * 13 + 8} rx={2} fill="var(--surface)" stroke="var(--border)" strokeWidth={1} />
                            <text x={4} y={11} fill="var(--muted)" fontSize={12} fontFamily="monospace">x≈{formatXLabel(cursor.value)}</text>
                            {plot.series.map((s, i) => {
                                const v = s.data[sampleIndex(i)]
                                if (v === undefined) return null
                                const color = s.color ?? PALETTE[i % PALETTE.length]
                                return (
                                    <text key={i} x={4} y={11 + (i + 1) * 13} fill={color} fontSize={12} fontFamily="monospace">
                                        {s.label}: ({formatTick(coordinates[i][sampleIndex(i)])}, {formatTick(v)})
                                    </text>
                                )
                            })}
                        </g>
                    </>
                )}
            </g>

            {/* Title */}
            {plot.title && (
                <text x={MARGIN.left + innerW / 2} y={12} textAnchor="middle" fill="var(--text)" fontSize={12} fontFamily="monospace" fontWeight="bold">
                    {plot.title}
                </text>
            )}
        </svg>
    )
}

const CheckedChart = (props: ChartProps) => {
    try { validatePlot(props.plot) } catch (error) {
        return <p role="alert" className="p-4 text-sm text-[var(--danger)]">{String(error)}</p>
    }
    return <>
        {props.plot.provenance && <details className="px-4 py-2 text-xs text-[var(--muted)]"><summary className="cursor-pointer">Signal source</summary><p className="mt-2 break-all">{props.plot.provenance}</p></details>}
        {props.plot.warning && <p role="status" className="px-4 pt-2 text-xs text-[var(--muted)]">{props.plot.warning}</p>}
        <Chart {...props} />
    </>
}

// ─── Legend ──────────────────────────────────────────────────────────────────

const Legend = ({ plot }: { plot: TPlot }) => (
    <div className="flex flex-wrap gap-x-4 gap-y-1 px-4 pb-3">
        {plot.series.map((s, i) => {
            const color = s.color ?? PALETTE[i % PALETTE.length]
            const isStem = (s.seriesType ?? plot.type) === "stem"
            return (
                <div key={i} className="flex items-center gap-1.5">
                    {isStem ? (
                        <svg width={10} height={12} className="flex-none">
                            <line x1={5} y1={12} x2={5} y2={2} stroke={color} strokeWidth={1} />
                            <circle cx={5} cy={2} r={1.5} fill={color} />
                        </svg>
                    ) : (
                        <div className="w-4 h-0.5 rounded" style={{ backgroundColor: color }} />
                    )}
                    <span className="text-xs font-mono text-gray-500">{s.label}</span>
                </div>
            )
        })}
    </div>
)

// ─── PlotPane ─────────────────────────────────────────────────────────────────

type PlotPaneProps = {
    plots: TPlot[]
    testName: string
}

const PlotPane = ({ plots, testName }: PlotPaneProps) => {
    const containerRef = useRef<HTMLDivElement>(null)
    const [containerWidth, setContainerWidth] = useState(600)

    React.useEffect(() => {
        if (!containerRef.current) return
        const ro = new ResizeObserver(entries => {
            const w = entries[0]?.contentRect.width
            if (w) setContainerWidth(w)
        })
        ro.observe(containerRef.current)
        return () => ro.disconnect()
    }, [])

    const chartW = Math.max(300, containerWidth - 32)
    const chartH = Math.max(180, Math.min(300, Math.floor(chartW * 0.45)))

    return (
        <div ref={containerRef} className="flex-1 overflow-y-auto bg-[var(--canvas)] px-4 py-4">
            <div className="text-sm text-[var(--text)] mb-4 font-medium">
                {testName} · plots
            </div>
            <div className="flex flex-col gap-6">
                {plots.map((plot, i) => (
                    <div key={i} className="border border-border rounded bg-[var(--surface)]">
                        <CheckedChart plot={plot} width={chartW} height={chartH} />
                        <Legend plot={plot} />
                    </div>
                ))}
            </div>
        </div>
    )
}

export default PlotPane
