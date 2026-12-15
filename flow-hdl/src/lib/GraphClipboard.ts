import type {Edge} from 'reactflow';
import type {TReactFlowNode} from '../types/TReactFlowNode.ts';
import {Block} from '../containers/Block.ts';
import {uniqueBlockName} from './BlockNames.ts';

/** Build the entire edit before committing any state or history. Coordinates are
 * already in graph space: projecting them again makes paste depend on zoom/pan. */
export function prepareGraphPaste(raw: string, existing: TReactFlowNode[], existingEdges: Edge[],
    makeId: () => string = () => crypto.randomUUID()) {
    const clipboard = JSON.parse(raw) as {nodes: TReactFlowNode[]; edges: Edge[]};
    if (!clipboard || !Array.isArray(clipboard.nodes) || !Array.isArray(clipboard.edges)) {
        throw new Error('Clipboard must contain block and wire arrays.');
    }
    const used = new Set([...existing, ...existingEdges].map(item => item.id));
    const allocate = (prefix: string) => {
        const base = `${prefix}_${makeId()}`;
        let id = base;
        for (let serial = 1; used.has(id); serial++) id = `${base}_${serial}`;
        used.add(id);
        return id;
    };
    const ids = new Map<string, string>();
    const nodes: TReactFlowNode[] = [];
    for (const node of clipboard.nodes) {
        if (!node || typeof node.id !== 'string' || ids.has(node.id)
            || !Number.isFinite(node.position?.x) || !Number.isFinite(node.position?.y)) {
            throw new Error('Clipboard contains an invalid or duplicate block.');
        }
        const data = new Block(node.data);
        data.name = uniqueBlockName(data.name, [...existing, ...nodes]);
        const id = allocate(data.id);
        ids.set(node.id, id);
        nodes.push({id, data, type: node.type ?? data.type, selected: true,
            position: {x: node.position.x + 50, y: node.position.y + 50},
            style: node.style, width: node.width, height: node.height});
    }
    const edges: Edge[] = clipboard.edges.map(edge => {
        if (!edge || !ids.has(edge.source) || !ids.has(edge.target)) {
            throw new Error('Clipboard wire references a block outside the selection.');
        }
        // Copy authored routing/labels, not cached types or simulation diagnostics.
        const data = {
            wireName: edge.data?.wireName,
            ...(Number.isFinite(edge.data?.centerX) ? {centerX: edge.data.centerX + 50} : {}),
            ...(Number.isFinite(edge.data?.centerY) ? {centerY: edge.data.centerY + 50} : {}),
        };
        return {id: allocate('edge'), type: edge.type, source: ids.get(edge.source)!,
            target: ids.get(edge.target)!, sourceHandle: edge.sourceHandle,
            targetHandle: edge.targetHandle, selected: true, data};
    });
    return {nodes, edges};
}
