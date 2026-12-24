import { useState, useCallback, useRef } from 'react'
import { Edge } from 'reactflow'
import type {TParam} from '../../types/TBlockProps.ts'
import {GraphHistory} from '../../lib/GraphHistory.ts'

type Snapshot = { nodes: any[]; edges: Edge[]; params: TParam[] }

/** The parameters of the level on the canvas. Undo restores them with its graph. */
export type LevelParameterState = { params: TParam[]; set: (params: TParam[]) => void }

export const useUndoRedo = (
    setNodes: (nodes: any[]) => void,
    setEdges: (edges: Edge[]) => void,
    level: React.MutableRefObject<LevelParameterState>,
) => {
    const history = useRef(new GraphHistory<Snapshot>())
    const [availability, setAvailability] = useState({canUndo: false, canRedo: false})
    const refresh = useCallback(() => setAvailability({
        canUndo: history.current.canUndo, canRedo: history.current.canRedo,
    }), [])

    const pushSnapshot = useCallback((nodes: any[], edges: Edge[]) => {
        history.current.push({nodes, edges, params: level.current.params})
        refresh()
    }, [refresh, level])

    const undo = useCallback((currentNodes: any[], currentEdges: Edge[]) => {
        const snapshot = history.current.undo({nodes: currentNodes, edges: currentEdges, params: level.current.params})
        if (!snapshot) return
        setNodes(snapshot.nodes)
        setEdges(snapshot.edges)
        if (snapshot.params !== level.current.params) level.current.set(snapshot.params)
        refresh()
    }, [setNodes, setEdges, refresh, level])

    const redo = useCallback((currentNodes: any[], currentEdges: Edge[]) => {
        const snapshot = history.current.redo({nodes: currentNodes, edges: currentEdges, params: level.current.params})
        if (!snapshot) return
        setNodes(snapshot.nodes)
        setEdges(snapshot.edges)
        if (snapshot.params !== level.current.params) level.current.set(snapshot.params)
        refresh()
    }, [setNodes, setEdges, refresh, level])

    return {
        clearHistory: useCallback(() => { history.current.clear(); refresh(); }, [refresh]),
        pushSnapshot,
        undo,
        redo,
        ...availability,
    }
}
