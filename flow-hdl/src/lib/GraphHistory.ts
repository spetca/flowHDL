/** Canvas-local immutable snapshots. No React state-updater side effects. */
export class GraphHistory<T> {
    private past: T[] = [];
    private future: T[] = [];
    get canUndo() { return this.past.length > 0; }
    get canRedo() { return this.future.length > 0; }
    clear() { this.past = []; this.future = []; }
    push(snapshot: T) {
        this.past = [...this.past, snapshot].slice(-50);
        this.future = [];
    }
    undo(current: T): T | undefined {
        if (!this.canUndo) return;
        const snapshot = this.past.pop()!;
        this.future.unshift(current);
        return snapshot;
    }
    redo(current: T): T | undefined {
        if (!this.canRedo) return;
        const snapshot = this.future.shift()!;
        this.past.push(current);
        return snapshot;
    }
}
