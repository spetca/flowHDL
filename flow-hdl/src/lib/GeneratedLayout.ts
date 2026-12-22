import type {TModuleGraph} from '../types/TModuleConfig.ts'

// A generator can supply an unplaced board. Preserve routed examples and even
// partially positioned user graphs. Keep feedback arcs out of the rank pass.
export function placeGeneratedGraph(graph:TModuleGraph) {
    if (graph.nodes.length < 2 || graph.edges.some(e=>e.data?._route) ||
        graph.nodes.some(n=>n.position?.x !== 0 || n.position?.y !== 0)) return

    const parents = new Map(graph.nodes.map(n=>[n.id, [] as string[]]))
    const children = new Map(graph.nodes.map(n=>[n.id, [] as string[]]))
    for (const edge of graph.edges) {
        parents.get(edge.target)?.push(edge.source)
        children.get(edge.source)?.push(edge.target)
    }
    const remaining = new Map([...parents].map(([id,list])=>[id,list.length]))
    const queue = graph.nodes.filter(n=>!remaining.get(n.id)).map(n=>n.id)
    const rank = new Map<string,number>()
    let cursor = 0
    for (const node of graph.nodes) {
        if (rank.has(node.id)) continue
        // A feedback loop has no remaining source. Break it at a stable node.
        if (cursor === queue.length) queue.push(node.id)
        while (cursor < queue.length) {
            const id = queue[cursor++]
            if (rank.has(id)) continue
            const level = parents.get(id)!.reduce((r,p)=>Math.max(r,1+(rank.get(p) ?? -1)),0)
            rank.set(id,level)
            for (const child of children.get(id)!) {
                const left = (remaining.get(child) ?? 0)-1
                remaining.set(child,left)
                if (!left) queue.push(child)
            }
        }
    }
    const columns: TModuleGraph['nodes'][] = []
    for (const node of graph.nodes) (columns[rank.get(node.id)!] ??= []).push(node)
    const rows = new Map<string,number>()
    const preferred = (id:string) => {
        const sources = parents.get(id)!
        return sources.reduce((sum,p)=>sum+(rows.get(p) ?? 0),0) / Math.max(1,sources.length)
    }
    let x = 0
    for (const column of columns) {
        column.sort((a,b)=>preferred(a.id)-preferred(b.id))
        let y = 0, width = 340
        for (const node of column) {
            const ports = Math.max(node.data.inputPorts.length,node.data.outputPorts.length)
            const height = Math.max(Number(node.style?.height)||0,180+ports*54)
            width = Math.max(width,Number(node.style?.width)||0)
            node.position = {x,y}
            rows.set(node.id,y)
            y += height+60
        }
        x += width+160
    }
}
