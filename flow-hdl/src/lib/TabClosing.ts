export type TabCloseAction = 'close' | 'others' | 'right';

/** Diagram is pinned regardless of where it appears in the tab array. */
export function tabsToClose(tabs: readonly {id:string}[], target:string, action:TabCloseAction): string[] {
    const index=tabs.findIndex(tab=>tab.id===target);
    if(index<0) return [];
    return tabs.filter((tab,i)=>tab.id!=='diagram' && (action==='close' ? tab.id===target
        : action==='others' ? tab.id!==target : i>index)).map(tab=>tab.id);
}
