import {useEffect,useRef} from 'react';
import {tabsToClose,type TabCloseAction} from '../../lib/TabClosing.ts';

export default function TabContextMenu({tabs,target,x,y,closeTab,dismiss}: {
    tabs:readonly {id:string}[];target:string;x:number;y:number;closeTab:(id:string)=>void;dismiss:()=>void;
}) {
    const menu=useRef<HTMLDivElement>(null);
    useEffect(()=>{
        const previous=document.activeElement;
        menu.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus();
        const outside=(event:PointerEvent)=>{if(!menu.current?.contains(event.target as Node))dismiss();};
        const escape=(event:KeyboardEvent)=>{if(event.key==='Escape'){event.preventDefault();dismiss();}};
        window.addEventListener('pointerdown',outside);
        window.addEventListener('keydown',escape);
        window.addEventListener('resize',dismiss);
        return ()=>{
            window.removeEventListener('pointerdown',outside);window.removeEventListener('keydown',escape);
            window.removeEventListener('resize',dismiss);
            if(previous instanceof HTMLElement && previous.isConnected) previous.focus();
        };
    },[dismiss]);
    const actions:[TabCloseAction,string][]=[['close','Close'],['others','Close Others'],['right','Close to the Right']];
    return <div ref={menu} role="menu" aria-label="Tab actions" onContextMenu={e=>e.preventDefault()}
        onKeyDown={event=>{
            event.stopPropagation();
            if(event.key==='Escape') {event.preventDefault();dismiss();}
            if(event.key==='ArrowDown'||event.key==='ArrowUp') {
                event.preventDefault();
                const buttons=Array.from(menu.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')??[]);
                const index=buttons.indexOf(document.activeElement as HTMLButtonElement);
                buttons[(index+(event.key==='ArrowDown'?1:-1)+buttons.length)%buttons.length]?.focus();
            }
        }} className="fixed z-[100] min-w-48 rounded border border-border bg-[var(--surface)] p-1 text-xs text-[var(--text)] shadow-xl"
        style={{left:Math.max(8,Math.min(x,window.innerWidth-208)),top:Math.max(8,Math.min(y,window.innerHeight-120))}}>
        {actions.map(([action,label])=>{
            const ids=tabsToClose(tabs,target,action);
            return <button key={action} role="menuitem" disabled={!ids.length}
                className="block w-full rounded px-3 py-2 text-left hover:bg-cyan/10 focus:bg-cyan/10 disabled:opacity-40"
                onClick={()=>{dismiss();ids.forEach(closeTab);}}>{label}</button>;
        })}
    </div>;
}
