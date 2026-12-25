export interface AppPreferences {
    synthesisVivadoPath?: string
    synthesisYosysPath?: string
    backendMode?: 'local' | 'remote'
    localBackendPath?: string
    localBackendPort?: number | 'auto'
    remoteUrl?: string
    remoteAuthToken?: string
    recentProjects?: string[]
    theme?: 'dark' | 'light'
    testLimits?: import('../lib/ComputeLimits.ts').ComputeLimits
}

export interface ElectronAPI {
    terminal?:import("./Terminal.ts").TerminalBridge
    sandboxed: boolean
    getApiBase(): string
    onBackendChanged(handler: (base: string) => void): () => void
    onBeforeClose(handler: () => Promise<boolean>): () => void
    platform: 'darwin' | 'win32' | 'linux'

    // Filesystem
    projectGitHash(project:string):Promise<string|null>
    listSavedRuns(project: string): Promise<Array<{path: string; name: string; meta?:import('../lib/TestMeta.ts').TestMeta; testId?: string; date: string; outcome: string; error?: string}>>
    readSavedRun(directory: string): Promise<Record<string, string>>
    createProject(parent: string, name: string, content: string): Promise<string>
    createExampleProject(name: string, content: string): Promise<string | null>
    saveProjectRun(project: string, testId: string, files: Record<string, string>): Promise<string>
    saveScriptRun(files: Record<string, string>): Promise<string | null>
    listProjectEntries(root: string, relative: string): Promise<Array<{name: string; directory: boolean}>>
    readProjectText(root: string, relative: string): Promise<string>
    explorerOperation(root:string, operation:import('./ExplorerOperation').ExplorerOperation, protectedPaths:string[]):Promise<import('./ExplorerOperation').ExplorerHistory>
    readFile(path: string): Promise<string>
    projectDigest(path: string): Promise<string | null>
    writeFile(path: string, content: string, expected?: string | null): Promise<void>
    listDirectory(path: string): Promise<string[]>
    ensureDirectory(path: string): Promise<void>
    deleteFile(path: string): Promise<void>

    // Dialogs
    openProjectDialog(): Promise<string | null>
    openDirectoryDialog(initialPath?: string): Promise<string | null>
    scanModuleFolders(): Promise<import('./ModuleLibrary').ModuleFolder[]>
    addModuleFolders(): Promise<boolean>
    removeModuleFolder(path: string): Promise<void>
    readModuleSource(root: string, relative: string): Promise<string>
    openFileDialog(options?: { defaultPath?: string; filters?: Array<{ name: string; extensions: string[] }> }): Promise<string | null>
    saveFileDialog(defaultName: string): Promise<string | null>
    confirm(message: string): Promise<boolean>

    // Backend log
    getBackendLog(): Promise<string>
    onBackendLog(callback: (line: string) => void): () => void

    // Preferences
    getPreferences(): Promise<AppPreferences>
    setPreferences(partial: Partial<AppPreferences>): Promise<void>

    // Backend restart
    restartBackend(): Promise<number>

    // System
    getAppVersion(): Promise<string>
    getPlatform(): Promise<'darwin' | 'win32' | 'linux'>
    openExternal(url: string): Promise<void>
}

declare global {
    interface Window {
        electronAPI?: ElectronAPI
    }
}

export type { AppPreferences, ElectronAPI }
