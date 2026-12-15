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
        node.position = layout.positions[node.id] ?? node.position
        if (node.data.graph && layout.nested[node.id]) applyExampleLayout(node.data.graph,layout.nested[node.id])
    }
    for (const edge of graph.edges) {
        const route = layout.routes[edge.id]
        if (route) edge.data = {...edge.data, centerX:undefined, centerY:undefined, _route:route}
    }
}
