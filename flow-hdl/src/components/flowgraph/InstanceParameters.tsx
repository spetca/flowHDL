import type {TReactFlowNode} from "../../types/TReactFlowNode.ts";
import type {TParam} from "../../types/TBlockProps.ts";
import {emitter} from "../../events/Emitter.ts";
import {ParameterSource, ParameterValueInput} from "../blocks/ParameterSource.tsx";

/** The parameters of the selected subsystem. They belong to the graph around it, so a linked library can have them too. */
export function InstanceParameters({node, scope}: {node: TReactFlowNode; scope: TParam[]}) {
    const {name, params} = node.data;
    const setParam = (param: TParam) =>
        emitter.emit("block_update", {id: node.id, patch: {params: params.map(item => item.id === param.id ? param : item)}});
    return <div role="group" aria-label={`Parameters of ${name}`} onKeyDown={event => event.stopPropagation()}
        className="flex flex-wrap items-center gap-x-5 gap-y-2 border-b border-border bg-[var(--surface)] px-3 py-2 text-xs text-[var(--text)]">
        <span>Parameters of {name}</span>
        {params.map(param => <div key={param.id} className="flex items-center gap-2">
            <span className="font-mono" title={param.description}>{param.id}</span>
            <ParameterValueInput param={param} disabled={false} onChange={value => setParam({...param, value} as TParam)}/>
            <ParameterSource param={param} scope={scope} setParam={setParam}/>
        </div>)}
    </div>;
}
