type ViteImportMeta = ImportMeta & {
    env?: {VITE_API_URL?: string};
};

/** One API origin shared by compiler, validation, and hardware simulation clients. */
export const API_BASE: string =
    (typeof window !== "undefined" ? window.electronAPI?.apiBase : undefined) ??
    (import.meta as ViteImportMeta).env?.VITE_API_URL ??
    "http://localhost:3000";
