import type {TCenterTab} from '../types/TCenterTab.ts';

export type Workspace = 'graph' | 'testbench' | 'results';
export function workspaceForTab(tab?: TCenterTab): Workspace {
    if (!tab || tab.kind === 'diagram' || tab.kind === 'hdl') return 'graph';
    return tab.kind === 'test' ? 'testbench' : 'results';
}
