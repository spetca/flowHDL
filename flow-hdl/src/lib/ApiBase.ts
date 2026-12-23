type ViteImportMeta = ImportMeta & {
    env?: {VITE_API_URL?: string};
    hot?: {dispose(handler: () => void): void};
};

const desktop = typeof window !== "undefined" ? window.electronAPI : undefined;

/** ES module imports stay live when the desktop backend changes port. */
export let API_BASE: string =
    desktop?.getApiBase() ??
    (import.meta as ViteImportMeta).env?.VITE_API_URL ??
    "http://localhost:3000";

const unsubscribe = desktop?.onBackendChanged(base => {API_BASE = base;});
if (unsubscribe) (import.meta as ViteImportMeta).hot?.dispose(unsubscribe);
