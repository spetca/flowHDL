import {FLOW_IR_FORMAT_VERSION, parseFlowDocument} from './FlowFormat.ts'
import {pinLibrarySnapshot} from './LibrarySubsystem.ts'
import {restoreExampleLayout} from './ExampleLayout.ts'
import type {TModuleConfig} from '../types/TModuleConfig.ts'

// Project tests and saved vectors belong to the source project. A parent
// gets only its hardware, including a pinned copy of the nested graph.
export async function customModuleConfig(content: string): Promise<TModuleConfig> {
    const {document} = parseFlowDocument(content)
    if (!document.id || typeof document.name !== 'string' || !document.name.trim())
        throw Error('Expected a named Flow module.')
    const {id, name, description, icon, combinatorial, parallelization, graph, params, libraryLink, clocking, hdl} = document
    await restoreExampleLayout(graph)
    const config = await pinLibrarySnapshot({format:'flow-ir', formatVersion:FLOW_IR_FORMAT_VERSION,
        id, name, description, icon, combinatorial, parallelization, graph, params, libraryLink, clocking, hdl})
    // Project files share the generic id "module". Give the user a meaningful
    // link label without leaking the absolute source path into the design.
    if (config.id === 'module' && config.libraryLink && !config.libraryLink.generator)
        config.libraryLink.libraryId = config.name
    return config
}
