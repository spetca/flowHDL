import {useCallback, useEffect} from "react";
import {useNodesState} from "reactflow";
import registry from "../../lib/Registry.ts";
import {Block} from "../../containers/Block.ts";
import {emitter} from "../../events/Emitter.ts";
import {uniqueBlockName} from '../../lib/BlockNames.ts';

export const nodeHooks = () => {
    const [nodes, setNodes, onNodesChange] = useNodesState<Block>([]);

    // Keep ReactFlow node data in sync when block params/ports change
    useEffect(() => {
        const handler = ({id, data}: {id: string; data: any}) => {
            setNodes(prev => prev.map((n: any) =>
                n.id === id ? {...n, data} : n
            ) as any);
        };
        emitter.on('block_update', handler);
        return () => { emitter.off('block_update', handler); };
    }, []);

    const onDrop = useCallback(
        (event: any) => {
            event.preventDefault();

            const data = JSON.parse(event.dataTransfer.getData("application/json"));
            const reactFlowBounds = event.target
                .closest(".react-flow")
                .getBoundingClientRect();

            const block = registry.get(data.registryKey)();
            const id = `${block.id}_${Date.now()}`;

            const newNode = {
                id: id,
                position: {
                    x: (event.clientX - reactFlowBounds.left - 100) / 1.5,
                    y: (event.clientY - reactFlowBounds.top - 50) / 1.5,
                },
                data: block,
                type: block.type || "default"
            };

            setNodes((nds) => [...nds, {...newNode, data: new Block({...block, name: uniqueBlockName(block.name, nds)})}]);
        },
        [nodes]
    );

    const onDragOver = useCallback((event: any) => {
        event.preventDefault();
        event.dataTransfer.dropEffect = "move";
    }, []);

    return {
        nodes,
        setNodes,
        onNodesChange,
        onDrop,
        onDragOver,
    };
};
