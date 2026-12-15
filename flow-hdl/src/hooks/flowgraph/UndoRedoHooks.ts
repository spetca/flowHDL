import { useState, useCallback, useRef } from 'react'
import { Edge } from 'reactflow'
import {GraphHistory} from '../../lib/GraphHistory.ts'

type Snapshot = { nodes: any[]; edges: Edge[] }

export const useUndoRedo = (
    setNodes: (nodes: any[]) => void,
    setEdges: (edges: Edge[]) => void,
) => {
    const history = useRef(new GraphHistory<Snapshot>())
    const [availability, setAvailability] = useState({canUndo: false, canRedo: false})
    const refresh = useCallback(() => setAvailability({
        canUndo: history.current.canUndo, canRedo: history.current.canRedo,
    }), [])

    const pushSnapshot = useCallback((nodes: any[], edges: Edge[]) => {
        history.current.push({nodes, edges})
        refresh()
    }, [refresh])

    const undo = useCallback((currentNodes: any[], currentEdges: Edge[]) => {
        const snapshot = history.current.undo({nodes: currentNodes, edges: currentEdges})
        if (!snapshot) return
        setNodes(snapshot.nodes)
        setEdges(snapshot.edges)
        refresh()
    }, [setNodes, setEdges, refresh])

    const redo = useCallback((currentNodes: any[], currentEdges: Edge[]) => {
        const snapshot = history.current.redo({nodes: currentNodes, edges: currentEdges})
        if (!snapshot) return
        setNodes(snapshot.nodes)
        setEdges(snapshot.edges)
        refresh()
    }, [setNodes, setEdges, refresh])

    return {
        clearHistory: useCallback(() => { history.current.clear(); refresh(); }, [refresh]),
        pushSnapshot,
        undo,
        redo,
        ...availability,
    }
}
