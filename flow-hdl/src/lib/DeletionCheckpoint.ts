/** ReactFlow 11 emits edge removals then node removals synchronously for one
 * deleteElements call. Capture their shared pre-edit state only once. This is
 * microtask-scoped, not a timer debounce that could merge separate user edits. */
export class DeletionCheckpoint {
    private pending = false;
    capture(checkpoint: () => void) {
        if (this.pending) return;
        this.pending = true;
        queueMicrotask(() => { this.pending = false; });
        checkpoint();
    }
}
