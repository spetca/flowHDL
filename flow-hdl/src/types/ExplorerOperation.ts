export type ExplorerOperation =
    | {kind:'create'; relative:string}
    | {kind:'rename'; relative:string; name:string}
    | {kind:'delete'; relative:string}
    | {kind:'undo'}
    | {kind:'redo'};
export type ExplorerHistory = {canUndo:boolean; canRedo:boolean};
