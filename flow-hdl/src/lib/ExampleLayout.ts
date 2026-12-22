import {placeGeneratedGraph} from './GeneratedLayout.ts'
import type {TModuleGraph} from '../types/TModuleConfig.ts'
import {terminalRow} from './NodeLayout.ts'
import type {Point} from './WireRouting.ts'

export type ExampleLayout = {
    spread?: string[]
    positions: Record<string,Point>
    routes: Record<string,Point[]>
    nested: Record<string,ExampleLayout>
}

// Only called on a private copy of a bundled example, never on a user's file.
export function applyExampleLayout(graph:TModuleGraph, layout:ExampleLayout) {
    for (const node of graph.nodes) {
        if (layout.spread?.includes(node.id)) node.style = {...node.style, ...terminalRow}
        if (layout.positions[node.id]) node.position = {...layout.positions[node.id]}
        if (node.data.graph && layout.nested[node.id]) applyExampleLayout(node.data.graph,layout.nested[node.id])
    }
    for (const edge of graph.edges) {
        const route = layout.routes[edge.id]
        if (route) edge.data = {...edge.data, centerX:undefined, centerY:undefined, _route:route}
    }
}

// Saved copies and direct imports can contain a generator's placeholder positions.
// Only repair an exact match for the bundled board, including its original positions.
export async function restoreExampleLayout(graph:TModuleGraph, generated=false) {
    if (graph.nodes.length && !graph.edges.some(e => e.data?._route)) {
        const {default: layouts} = await import('virtual:example-layouts')
        for (const {file, nodes, layout} of layouts) {
            if (graph.nodes.length !== nodes.length ||
                graph.nodes.some(n => !nodes.includes(n.id))) continue
            const source = await fetch('./' + file).catch(() => null)
            if (!source?.ok) continue
            const original:TModuleGraph = (await source.json()).graph
            const sameBoard = (g:TModuleGraph) => JSON.stringify([
                g.nodes.map(n => [n.id, n.data.id, n.position?.x, n.position?.y, n.style?.width, n.style?.height]),
                g.edges.map(e => [e.id, e.source, e.sourceHandle, e.target, e.targetHandle, e.data?.centerX, e.data?.centerY])
            ])
            if (sameBoard(original) !== sameBoard(graph)) continue
            applyExampleLayout(graph, {...await layout(), nested:{}})
            break
        }
    }
    if (generated) placeGeneratedGraph(graph)
    for (const node of graph.nodes) {
        if (node.data.graph) await restoreExampleLayout(node.data.graph, !!node.data.libraryLink?.generator)
    }
}
