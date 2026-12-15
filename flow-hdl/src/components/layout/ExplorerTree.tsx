import {useMemo, useState} from "react";
import {useTree} from "@headless-tree/react";
import {asyncDataLoaderFeature, hotkeysCoreFeature, selectionFeature} from "@headless-tree/core";
import {ChevronDown, ChevronRight, File, Folder, FilePlus, Pencil, Trash2, Undo2, Redo2} from "lucide-react";
import type {ExplorerOperation} from '../../types/ExplorerOperation.ts';

type Entry = {name:string; directory:boolean; relative:string};
export type FileView = "default" | "json" | "graph";

/** Tree interaction is library-owned; file IO remains behind the Electron bridge. */
export function ExplorerTree({root, protectedPaths, onOpen}: {root:string; protectedPaths:string[]; onOpen:(relative:string, view?:FileView)=>Promise<void>}) {
    const [error, setError] = useState('');
    const [selected,setSelected] = useState<Entry | null>(null);
    const [action,setAction] = useState<'create'|'rename'|'delete'|null>(null);
    const [name,setName] = useState('');
    const [busy,setBusy] = useState(false);
    const [context,setContext] = useState<{x:number;y:number}|null>(null);
    const execute = async (operation:ExplorerOperation) => {
        if (busy) return;
        setBusy(true);
        try {
            await window.electronAPI!.explorerOperation(root,operation,protectedPaths);
            setAction(null); setError('');
            await Promise.all([tree.getRootItem(),...tree.getItems().filter(item=>item.isFolder())].map(item=>item.invalidateChildrenIds()));
            setSelected(null);
        } catch(error) {setError(String(error));}
        finally {setBusy(false);}
    };
    const begin = (next:'create'|'rename'|'delete') => {
        setContext(null);
        setName(next==='rename' ? selected?.name ?? '' : 'untitled.txt');
        setAction(next);
    };
    const entries = useMemo(() => new Map<string,Entry>([['/', {name:root,directory:true,relative:''}]]),[root]);
    const tree = useTree<Entry>({
        rootItemId:'/',
        getItemName:item=>item.getItemData().name,
        isItemFolder:item=>item.getItemData().directory,
        createLoadingItemData:()=>({name:'Loading…',directory:false,relative:''}),
        onPrimaryAction:item=>{if(!item.isFolder() && !item.isLoading()) void onOpen(item.getItemData().relative);},
        dataLoader:{
            getItem:async id=>entries.get(id) ?? {name:id,directory:false,relative:id},
            getChildrenWithData:async id=>{
                const relative = id==='/' ? '' : id;
                try {
                    const children = await window.electronAPI!.listProjectEntries(root,relative);
                    setError('');
                    return children.map(child=>{
                        const path = relative ? `${relative}/${child.name}` : child.name;
                        const data = {...child,relative:path};
                        entries.set(path,data);
                        return {id:path,data};
                    });
                } catch(error) {setError(String(error));return [];}
            },
        },
        features:[asyncDataLoaderFeature,hotkeysCoreFeature,selectionFeature],
    });
    return <div onKeyDown={event=>{
        event.stopPropagation();
        if (event.key==='Escape') {setContext(null);setAction(null);return;}
        if ((event.target as HTMLElement).tagName==='INPUT') return;
        if ((event.ctrlKey || event.metaKey) && ['z','y'].includes(event.key.toLowerCase())) {
            event.preventDefault();
            void execute({kind:event.shiftKey || event.key.toLowerCase()==='y' ? 'redo':'undo'});
        } else if (event.key==='Delete' && selected && !selected.directory) {event.preventDefault();begin('delete');}
        else if (event.key==='F2' && selected && !selected.directory) {event.preventDefault();begin('rename');}
    }}>
        <div role="toolbar" aria-label="File operations" className="flex items-center gap-1 px-2 py-1 text-[var(--text)]">
            {([
                {label:'New file',Icon:FilePlus,run:()=>begin('create'),disabled:busy},
                {label:'Rename (F2)',Icon:Pencil,run:()=>begin('rename'),disabled:busy || !selected || selected.directory},
                {label:'Delete (recoverable)',Icon:Trash2,run:()=>begin('delete'),disabled:busy || !selected || selected.directory},
                {label:'Undo file operation (Ctrl/Cmd+Z)',Icon:Undo2,run:()=>void execute({kind:'undo'}),disabled:busy},
                {label:'Redo file operation (Ctrl/Cmd+Shift+Z)',Icon:Redo2,run:()=>void execute({kind:'redo'}),disabled:busy},
            ]).map(({label,Icon,run,disabled})=><button key={label} title={label} aria-label={label} onClick={run} disabled={disabled}
                className="rounded p-1.5 hover:bg-cyan/10 focus-visible:outline focus-visible:outline-cyan disabled:opacity-30"><Icon size={14}/></button>)}
        </div>
        {context && <div className="fixed inset-0 z-50" onPointerDown={()=>setContext(null)}>
            <div role="menu" aria-label="File actions" onPointerDown={event=>event.stopPropagation()}
                className="absolute flex w-48 flex-col rounded border border-border bg-[var(--surface)] p-1 text-xs text-[var(--text)] shadow-xl"
                style={{left:Math.min(context.x,window.innerWidth-200),top:Math.min(context.y,window.innerHeight-130)}}>
                <button role="menuitem" autoFocus className="p-2 text-left hover:bg-cyan/10" onClick={()=>begin('create')}>New file…</button>
                <button role="menuitem" disabled={!selected || selected.directory} className="p-2 text-left hover:bg-cyan/10 disabled:opacity-30" onClick={()=>begin('rename')}>Rename…</button>
                <button role="menuitem" disabled={!selected || selected.directory} className="p-2 text-left hover:bg-cyan/10 disabled:opacity-30" onClick={()=>begin('delete')}>Delete…</button>
            </div>
        </div>}
        {action && <form className="space-y-2 border-y border-border p-3 text-xs" onSubmit={event=>{
            event.preventDefault();
            if (action==='create') {
                const directory = selected?.directory ? selected.relative : selected?.relative.split('/').slice(0,-1).join('/') ?? '';
                if (!name.trim() || /[\\/]/.test(name) || name.startsWith('.')) {setError('Enter a non-hidden filename without path separators.');return;}
                void execute({kind:'create',relative:directory ? `${directory}/${name}`:name});
            } else if(selected) void execute(action==='delete' ? {kind:'delete',relative:selected.relative} : {kind:'rename',relative:selected.relative,name});
        }}>
            {action==='delete' ? <p>Delete {selected?.name}? It will be kept in .flow-recovery. Undo restores it during this session.</p>
                : <label className="block">{action==='rename' ? 'Rename file':'New file name'}<input autoFocus value={name} onChange={event=>setName(event.target.value)} className="mt-1 w-full rounded border border-border bg-[var(--surface)] px-2 py-1 text-[var(--text)]"/></label>}
            <button disabled={busy} type="submit" className="mr-3 text-cyan">{action==='delete'?'Delete':'Apply'}</button>
            <button type="button" onClick={()=>setAction(null)}>Cancel</button>
        </form>}
        <div {...tree.getContainerProps('Project files')}>
            {tree.getItems().map(item=>{
                const entry = item.getItemData();
                return <div key={item.getKey()} className="flex items-center" onFocus={()=>setSelected(entry)} onContextMenu={event=>{event.preventDefault();setSelected(entry);setContext({x:event.clientX,y:event.clientY});}} style={{paddingLeft:item.getItemMeta().level*12}}>
                    <button {...item.getProps()} title={entry.relative}
                        data-selected={item.isSelected()}
                        className="sidebar-row flex min-w-0 flex-1 items-center gap-2 rounded-r px-3 py-1.5 text-left text-xs">
                        {entry.directory ? <>{item.isExpanded() ? <ChevronDown size={12}/> : <ChevronRight size={12}/>}<Folder size={14}/></> : <File size={14}/>}
                        <span className="truncate">{entry.name}</span>
                    </button>
                    {!entry.directory && /\.flow$/i.test(entry.name) && <button className="px-2 text-xs text-cyan" title="View project JSON (read-only; edit in the diagram)" onClick={()=>void onOpen(entry.relative,'json')}>JSON</button>}
                    {!entry.directory && /\.json$/i.test(entry.name) && <button className="px-2 text-xs text-cyan" title="Import JSON as a graph snapshot (Save As .flow to edit)" onClick={()=>void onOpen(entry.relative,'graph')}>Graph</button>}
                </div>;
            })}
        </div>
        {tree.getRootItem().isLoading() && <p className="px-3 py-2 text-xs text-[var(--muted)]">Loading…</p>}
        {!tree.getRootItem().isLoading() && tree.getItems().length===0 && !error && <p className="px-3 py-2 text-xs text-[var(--muted)]">Empty folder</p>}
        {error && <p role="alert" className="px-3 py-2 text-xs text-red-500">{error}</p>}
    </div>;
}
