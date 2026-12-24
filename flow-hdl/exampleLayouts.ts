import {libraryDescriptions, moduleFolders, starterExamples} from './src/lib/LibraryOrganization.ts'
import ELK, {type ElkNode} from 'elkjs/lib/elk.bundled.js'
import {mkdir, readFile, readdir, writeFile} from 'node:fs/promises'
import {createHash} from 'node:crypto'
import {join} from 'node:path'
import type {Plugin} from 'vite'
import type {TModuleGraph} from './src/types/TModuleConfig.ts'
import {fitBoundaryNodeSize, fitNodeSize, portRows, terminalRow} from './src/lib/NodeLayout.ts'
import {portDisplayName} from './src/lib/BlockPresentation.ts'
import {formatPortType} from './src/lib/PortType.ts'
import {portFormat} from './src/lib/SignalType.ts'
import {snapBend, type Point} from './src/lib/WireRouting.ts'
import {upgradedGraph} from './src/lib/SignalMigration.ts'
import type {ExampleLayout} from './src/lib/ExampleLayout.ts'

const elk = new ELK()
export function geometry(node: TModuleGraph['nodes'][number]) {
    const {id, name, inputPorts, outputPorts, graph, params} = node.data
    const boundary = id === 'inPort' || id === 'outPort'
    const labels = [...inputPorts.map((p,i) => portDisplayName(id,p,'input',i,graph)),
        ...outputPorts.map((p,i) => portDisplayName(id,p,'output',i,graph))]
    const labeled = !boundary && node.type === 'defaultNode' && labels.some(Boolean)
    const count = Math.max(inputPorts.length,outputPorts.length)
    const rows = portRows(count,labeled,node.style)
    const size = boundary ? fitBoundaryNodeSize(name) : fitNodeSize(120, rows.height,
        node.type === 'defaultNode' ? 70 : 80, labeled ? labels : [], [...inputPorts,...outputPorts].map(port => formatPortType(portFormat(port))), params?.length ?? 0)
    const width = Math.max(size.width, Number(node.style?.width) || 0)
    const height = Math.max(size.height, Number(node.style?.height) || 0)
    const ports = (side: 'WEST'|'EAST', list: typeof inputPorts) => list.map((p,i) => ({
        id: JSON.stringify([node.id,side,p.id]), width:0, height:0, x:side === 'WEST' ? 0 : width,
        y:boundary ? Math.round(height/20)*10 : rows.y(i),
        layoutOptions:{'elk.port.side':side}
    }))
    // Reserve the caption below the body and leave space for branch channels.
    return {id:node.id, width, height:height+30, ports:[...ports('WEST',inputPorts),...ports('EAST',outputPorts)],
        layoutOptions:{'elk.portConstraints':'FIXED_POS'}}
}

export async function layoutGraph(graph:TModuleGraph):Promise<ExampleLayout> {
    // Match the port spacing to adjacent stacks of independent terminals.
    const types = new Map(graph.nodes.map(n => [n.id,n.data.id]))
    const incoming = new Map<string,number>(), outgoing = new Map<string,number>()
    const fanout = new Map<string,number>()
    for (const {source} of graph.edges) fanout.set(source,(fanout.get(source) ?? 0)+1)
    for (const {source,target} of graph.edges) {
        if (types.get(source)==='inPort' && fanout.get(source)===1)
            incoming.set(target,(incoming.get(target) ?? 0)+1)
        if (types.get(target)==='outPort') outgoing.set(source,(outgoing.get(source) ?? 0)+1)
    }
    const spread = graph.nodes.filter(n => Math.max(n.data.inputPorts.length,n.data.outputPorts.length)<=5 &&
        (Math.max(incoming.get(n.id) ?? 0,outgoing.get(n.id) ?? 0)>=2 ||
         n.data.inputPorts.filter(p=>p.signal.type.complexity==='complex').length>=2)).map(n => n.id)
    let layout = await routeGraph(graph,spread,'1')
    const score = routingScore(layout.routes)
    // Try another deterministic ordering without sacrificing existing straight runs.
    if (score.crossings) {
        const alternative = await routeGraph(graph,spread,'42')
        const other = routingScore(alternative.routes)
        if (other.straight >= score.straight && other.crossings <= score.crossings &&
            (other.crossings < score.crossings || other.straight > score.straight || other.bends < score.bends))
            layout = alternative
    }
    for (const n of graph.nodes) if (n.data.graph) layout.nested[n.id] = await layoutGraph(n.data.graph)
    return layout
}

export function routingScore(routes: Record<string,Point[]>) {
    const horizontal: Array<[number,number,number]> = []
    const vertical: Array<[number,number,number]> = []
    let bends = 0, straight = 0
    for (const points of Object.values(routes)) {
        bends += points.length - 2
        if (points.length === 2) straight++
        for (let i = 1; i < points.length; i++) {
            const a = points[i-1], b = points[i]
            if (a.y === b.y) horizontal.push([a.y,Math.min(a.x,b.x),Math.max(a.x,b.x)])
            else vertical.push([a.x,Math.min(a.y,b.y),Math.max(a.y,b.y)])
        }
    }
    // Shared runs and T junctions do not cross through each other.
    const crossings = new Set<string>()
    for (const [y,left,right] of horizontal) for (const [x,top,bottom] of vertical) {
        if (x>left && x<right && y>top && y<bottom) crossings.add(x+','+y)
    }
    return {crossings:crossings.size,bends,straight}
}

async function routeGraph(graph:TModuleGraph,spread:string[],seed:string) {
    // A complex product can occupy 22 characters. Leave a full line for
    // each component at closely spaced mixer inputs, even beside a fork.
    const complex = graph.nodes.some(n=>n.data.outputPorts.some(p=>p.signal.type.complexity==='complex'))
    const children = graph.nodes.map(n => geometry(spread.includes(n.id) ? {...n,style:{...n.style,...terminalRow}} : n))
    const result:ElkNode = await elk.layout({id:'$root',children,
        edges:graph.edges.map((e,i)=>({id:'edge:'+i, sources:[JSON.stringify([e.source,'EAST',e.sourceHandle])],
            targets:[JSON.stringify([e.target,'WEST',e.targetHandle])]})),
        layoutOptions:{
            'elk.algorithm':'layered','elk.direction':'RIGHT','elk.edgeRouting':'ORTHOGONAL',
            'elk.spacing.nodeNode':'50','elk.spacing.edgeNode':'30','elk.spacing.edgeEdge':'20',
            'elk.layered.spacing.nodeNodeBetweenLayers':complex?'230':'110',
            'elk.layered.spacing.edgeNodeBetweenLayers':complex?'110':'40',
            'elk.layered.spacing.edgeEdgeBetweenLayers':'20','elk.layered.nodePlacement.favorStraightEdges':'true',
            'elk.randomSeed':seed, 'elk.layered.thoroughness':'12','elk.layered.feedbackEdges':'true'
        }})
    const layout:ExampleLayout = {positions:{},routes:{},nested:{},spread}
    for (const n of result.children!) layout.positions[n.id] = snapBend({x:n.x!,y:n.y!})
    for (const edge of result.edges!) {
        const section = edge.sections![0]
        const original = graph.edges[Number(edge.id.slice(5))]
        layout.routes[original.id] = [section.startPoint,...section.bendPoints ?? [],section.endPoint].map(p=>snapBend(p))
    }
    return layout
}

// Compute once in Vite. Neither ELK nor its worker is shipped to the renderer.
export function exampleLayouts():Plugin {
    const id = 'virtual:example-layouts'
    const prefix = 'virtual:flow-layout/'
    const paths = new Map<string, string>()
    let cacheDir: string | undefined
    const bundledTests = new Set([...starterExamples, 'stop_counter', 'rollover_counter'])
    let production = false
    let dependencies: string[] = []
    return {name:'example-layouts',resolveId(source){if(source===id || paths.has(source)) return '\0'+source},
        configResolved(config) {
            production = config.command === 'build'
            cacheDir = config.cacheDir
            // Vite bundles the layout code and its local imports into the config.
            dependencies = [...config.configFileDependencies, join(config.root,'package-lock.json')]
        },
        // Vite copies public assets before writing the renderer bundle. Keep
        // IP verification suites and the selected core module tests.
        async writeBundle(options) {
            if (!options.dir) return
            const directory = join(options.dir, 'coreModules')
            for (const file of await readdir(directory)) {
                if (!file.endsWith('.json')) continue
                const path = join(directory, file)
                const config = JSON.parse(await readFile(path, 'utf8'))
                if (bundledTests.has(config.name) || !config.tests?.length) continue
                delete config.tests
                await writeFile(path, JSON.stringify(config))
            }
        },
        async load(source) {
            if (source === '\0'+id) {
                const entries = []
                for (const folder of moduleFolders) {
                    const dir = join(process.cwd(),'public',folder)
                    for (const name of (await readdir(dir)).sort()) {
                        if (!name.endsWith('.json')) continue
                        const path = join(dir,name)
                        this.addWatchFile(path)
                        const file = folder+'/'+name
                        const config = JSON.parse(await readFile(path,'utf8'))
                        if (!config.graph) continue
                        const entry = {file, id:config.id, name:config.name, description:libraryDescriptions[config.id] ?? config.description,
                            count: folder==='coreModules' && production && !bundledTests.has(config.name)
                                ? 0 : config.tests?.length ?? 0,
                            nodes:config.graph.nodes.map((n:{id:string})=>n.id)}
                        paths.set(prefix+file+'.mjs',path)
                        entries.push('{...'+JSON.stringify(entry)+', layout:()=>import('+JSON.stringify(prefix+file+'.mjs')+').then(m=>m.default)}')
                    }
                }
                return 'export default ['+entries.join(',')+']'
            }
            if (!source.startsWith('\0'+prefix)) return
            const path = paths.get(source.slice(1))
            if (!path) return
            this.addWatchFile(path)
            const contents = await readFile(path,'utf8')
            let cache: string | undefined
            if (cacheDir) {
                try {
                    const hash = createHash('sha256').update(contents)
                    for (const file of dependencies) hash.update(await readFile(file))
                    cache = join(cacheDir,'flow-layouts',hash.digest('hex')+'.json')
                    return 'export default '+JSON.stringify(JSON.parse(await readFile(cache,'utf8')))
                } catch { /* Cold cache. Compute just this diagram. */ }
            }
            const layout = await layoutGraph(upgradedGraph(JSON.parse(contents).graph))
            const json = JSON.stringify(layout)
            if (cache && cacheDir) {
                try {
                    await mkdir(join(cacheDir,'flow-layouts'),{recursive:true})
                    await writeFile(cache,json)
                } catch { this.warn('Could not cache layout for '+path) }
            }
            return 'export default '+json
        }}
}
