import { contextBridge, ipcRenderer } from 'electron'
import type {ElectronAPI} from '../src/types/electron'

// Read the backend port synchronously at preload time.
// main.ts handles 'get-api-port' and returns the port immediately.
let apiPort = ipcRenderer.sendSync('get-api-port') as number
const getApiBase = () => `http://127.0.0.1:${apiPort}`
const backendListeners = new Set<(base:string) => void>()
function updatePort(port: number) {
    if (port === apiPort) return
    apiPort = port
    for (const listener of backendListeners) listener(getApiBase())
}
ipcRenderer.on('backend-changed', (_event, port:number) => updatePort(port))

let beforeClose: (() => Promise<boolean>) | undefined
ipcRenderer.on('before-close', async (_event, request:string) => {
    let approved = false
    try {
        approved = beforeClose ? await beforeClose() : true
    } catch (error) {
        console.error('Could not prepare editor for close', error)
    } finally {
        ipcRenderer.send('close-result', request, approved)
    }
})

contextBridge.exposeInMainWorld('electronAPI', {
    sandboxed: process.sandboxed,
    terminal: {
        start:(id:string,project:string|null,cols:number,rows:number)=>ipcRenderer.invoke('terminal:start',id,project,cols,rows),
        write:(id:string,data:string)=>ipcRenderer.send('terminal:write',id,data),
        ack:(id:string,length:number)=>ipcRenderer.send('terminal:ack',id,length),
        resize:(id:string,cols:number,rows:number)=>ipcRenderer.send('terminal:resize',id,cols,rows),
        close:(id:string)=>ipcRenderer.send('terminal:close',id),
        attach:(id:string,text:string)=>ipcRenderer.invoke('terminal:attach',id,text),
        subscribe:(callback:(packet:import('../src/types/Terminal.ts').TerminalEvent)=>void)=>{
            const receive=(_event:Electron.IpcRendererEvent,packet:import('../src/types/Terminal.ts').TerminalEvent)=>callback(packet);
            ipcRenderer.on('terminal:event',receive);
            return ()=>ipcRenderer.removeListener('terminal:event',receive);
        },
    },
    // ── Backend URL + platform ────────────────────────────────────────────────
    getApiBase,
    onBackendChanged: handler => {
        backendListeners.add(handler)
        return () => {backendListeners.delete(handler)}
    },
    onBeforeClose: handler => {
        beforeClose = handler
        return () => {if (beforeClose === handler) beforeClose = undefined}
    },
    platform: process.platform as ElectronAPI['platform'],

    // ── Filesystem ───────────────────────────────────────────────────────────
    projectGitHash: (project:string) => ipcRenderer.invoke('project-git-hash',project),
    listSavedRuns: (project: string) => ipcRenderer.invoke('list-saved-runs', project),
    readSavedRun: (directory: string) => ipcRenderer.invoke('read-saved-run', directory),
    createProject: (parent, name, content) => ipcRenderer.invoke('create-project', parent, name, content),
    createExampleProject: (name: string, content: string) => ipcRenderer.invoke('create-example-project', name, content),
    saveProjectRun: (project: string, testId: string, files: Record<string, string>) => ipcRenderer.invoke('save-project-run', project, testId, files),
    saveScriptRun: (files: Record<string, string>) => ipcRenderer.invoke('save-script-run', files),
    listProjectEntries: (root: string, relative: string) => ipcRenderer.invoke('list-project-entries', root, relative),
    readProjectText: (root: string, relative: string) => ipcRenderer.invoke('read-project-text', root, relative),
    explorerOperation: (root: string, operation: import('../src/types/ExplorerOperation').ExplorerOperation, protectedPaths:string[]) => ipcRenderer.invoke('explorer-operation', root, operation, protectedPaths),
    readFile: (filePath: string) =>
        ipcRenderer.invoke('read-file', filePath),

    projectDigest: filePath => ipcRenderer.invoke('project-digest', filePath),
    writeFile: (filePath, content, expected) =>
        ipcRenderer.invoke('write-file', filePath, content, expected),

    listDirectory: (dirPath: string) =>
        ipcRenderer.invoke('list-directory', dirPath),

    ensureDirectory: (dirPath: string) =>
        ipcRenderer.invoke('ensure-directory', dirPath),

    deleteFile: (filePath: string) =>
        ipcRenderer.invoke('delete-file', filePath),

    // ── Dialogs ──────────────────────────────────────────────────────────────
    openProjectDialog: () =>
        ipcRenderer.invoke('open-project-dialog'),

    openDirectoryDialog: (initialPath?: string) =>
        ipcRenderer.invoke('open-directory-dialog', initialPath),

    scanModuleFolders: () => ipcRenderer.invoke('scan-module-folders'),
    addModuleFolders: () => ipcRenderer.invoke('add-module-folders'),
    removeModuleFolder: (path: string) => ipcRenderer.invoke('remove-module-folder', path),
    readModuleSource: (root: string, relative: string) => ipcRenderer.invoke('read-module-source', root, relative),

    openFileDialog: (options?: { defaultPath?: string; filters?: Array<{ name: string; extensions: string[] }> }) =>
        ipcRenderer.invoke('open-file-dialog', options ?? {}),

    saveFileDialog: (defaultName: string) =>
        ipcRenderer.invoke('save-file-dialog', defaultName),

    /** Native confirm dialog — replaces window.confirm() */
    confirm: (message: string) =>
        ipcRenderer.invoke('confirm-dialog', message),

    // ── Backend log ───────────────────────────────────────────────────────────
    getBackendLog: () =>
        ipcRenderer.invoke('get-backend-log'),

    onBackendLog: (callback: (line: string) => void) => {
        ipcRenderer.send('subscribe-backend-log')
        const listener = (_event: Electron.IpcRendererEvent, line: string) => callback(line)
        ipcRenderer.on('backend-log-line', listener)
        return () => ipcRenderer.removeListener('backend-log-line', listener)
    },

    // ── Preferences ───────────────────────────────────────────────────────────
    getPreferences: () =>
        ipcRenderer.invoke('get-preferences'),

    setPreferences: (partial: Record<string, unknown>) =>
        ipcRenderer.invoke('set-preferences', partial),

    // ── Backend restart ───────────────────────────────────────────────────────
    restartBackend: async () => {
        const port = await ipcRenderer.invoke('restart-backend')
        updatePort(port)
        return port
    },

    // ── System ────────────────────────────────────────────────────────────────
    getAppVersion: () =>
        ipcRenderer.invoke('get-app-version'),

    getPlatform: () =>
        ipcRenderer.invoke('get-platform'),

    openExternal: (url: string) =>
        ipcRenderer.invoke('open-external', url),
} satisfies ElectronAPI)
