import {useEffect, useRef, useState} from 'react';
import {getNodesBounds, MiniMap, Panel, useNodesInitialized, useReactFlow, useStore} from 'reactflow';

// Wide pipelines can be hundreds of blocks long. Start at the input stage and
// keep the entire circuit available in the navigator and the Fit view control.
export default function ExampleNavigator() {
    const ready = useNodesInitialized();
    const {getNodes, getEdges, setViewport, fitView} = useReactFlow();
    const width = useStore(s => s.width);
    const height = useStore(s => s.height);
    const initialized = useRef(false);
    const [large, setLarge] = useState(false);

    function focusInputs(startAtPort = true) {
        const nodes = getNodes();
        if (!nodes.length) return;
        const inputs = nodes.filter(n => n.data.id === 'inPort');
        const sources = new Set(inputs.map(n => n.id));
        const next = new Set(getEdges().filter(e => sources.has(e.source)).map(e => e.target));
        const zoom = 0.82;
        // Prefer the input with the most connected logic in view. If the inputs
        // drive very long buses, start at their first processing stage instead.
        let best = {score: -Infinity, x: 0, y: 0};
        const bounds = getNodesBounds(nodes);
        for (const anchor of nodes) {
            const input = sources.has(anchor.id);
            if (inputs.length && !input && (startAtPort || !next.has(anchor.id))) continue;
            for (const row of [0.45, 0.23, 0.65]) {
                const x = 46 - anchor.position.x * zoom;
                const y = Math.min(78 - bounds.y * zoom,
                    Math.max(height * row - anchor.position.y * zoom,
                        height - 54 - (bounds.y + bounds.height) * zoom));
                let score = input ? 8 : 0;
                let visibleLogic = 0;
                for (const node of nodes) {
                    const left = x + node.position.x * zoom, top = y + node.position.y * zoom;
                    const right = left + (node.width ?? 0) * zoom;
                    const bottom = top + ((node.height ?? 0) + 30) * zoom;
                    if (right <= 0 || left >= width || bottom <= 0 || top >= height) continue;
                    const covered = right > width - 205 && bottom > height - 140;
                    const clipped = left < 0 || top < 0 || right > width || bottom > height;
                    if (!covered && !clipped && !sources.has(node.id)) visibleLogic++;
                    score += covered || clipped ? -1 : sources.has(node.id) ? 3 : 1;
                }
                if (!visibleLogic) score -= 50;
                if (score > best.score) best = {score, x, y};
            }
        }
        void setViewport({x: best.x, y: best.y, zoom});
    }
    useEffect(() => {
        if (!ready || !width || !height || initialized.current) return;
        const frame = requestAnimationFrame(() => {
            const nodes = getNodes();
            if (!nodes.length || !getEdges().some(e => e.data?._route)) return;
            initialized.current = true;
            const box = getNodesBounds(nodes);
            if (Math.min(width / box.width, height / box.height) < 0.55) {
                setLarge(true);
                if (!nodes.some(n => n.selected)) focusInputs(false);
            }
        });
        return () => cancelAnimationFrame(frame);
    }, [ready, width, height, getNodes, getEdges]);

    if (!large) return null;
    return <>
        <MiniMap pannable zoomable nodeColor="var(--accent)" maskColor="rgba(100,110,125,.38)"
            style={{width:180, height:84, background:'var(--surface)', bottom:28}} />
        <Panel position="bottom-right" className="flex gap-2 text-xs bg-panel">
            <button className="px-2 py-1" onClick={() => focusInputs()}>Show inputs</button>
            <button className="px-2 py-1" onClick={() => fitView({padding:0.1, minZoom:0.01})}>Overview</button>
        </Panel>
    </>;
}
