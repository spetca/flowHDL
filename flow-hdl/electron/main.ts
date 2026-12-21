import { app, BrowserWindow, ipcMain, dialog, nativeTheme, shell } from 'electron'
import {registerTerminal} from './terminal';
import {validateSynthesisPath} from './synthesisSettings';
import {listProjectEntries, readProjectText} from './projectFiles';
import {explorerOperation} from './explorerOperations';
import {saveScriptRunFiles} from './scriptRunFiles';
import {createExampleProject, saveProjectRun} from './projectWorkspace';
import {projectGitHash} from './testResults';
import {listSavedRuns, readSavedRun} from './savedRuns';
import {backendLaunch} from './backendRuntime';
import { spawn, ChildProcess } from 'child_process'
import * as path from 'path'
import * as fs from 'fs'
import * as net from 'net'
import { fileURLToPath } from 'url'

// ESM polyfill for __dirname
const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)

// ─── State ────────────────────────────────────────────────────────────────────

let mainWindow: BrowserWindow | null = null
let flowBuildProcess: ChildProcess | null = null
let flowBuildPort = 3000
let backendLog: string[] = []
const logListeners = new Set<Electron.WebContents>()

// ─── Helpers ──────────────────────────────────────────────────────────────────

function findFreePort(): Promise<number> {
    return new Promise((resolve, reject) => {
        const server = net.createServer()
        server.listen(0, '127.0.0.1', () => {
            const port = (server.address() as net.AddressInfo).port
            server.close(() => resolve(port))
        })
        server.on('error', reject)
    })
}

async function waitForBackend(port: number, timeoutMs = 30_000): Promise<void> {
    const deadline = Date.now() + timeoutMs
    let lastError = ''
    while (Date.now() < deadline) {
        if (!flowBuildProcess) throw new Error('flow-build exited before it became ready')
        try {
            const res = await fetch(`http://127.0.0.1:${port}/health/`, {signal: AbortSignal.timeout(2000)})
            if (res.ok) return
            lastError = 'HTTP ' + res.status
        } catch (error) { lastError = String(error) }
        await new Promise(r => setTimeout(r, 500))
    }
    throw new Error(`flow-build did not respond on port ${port} within ${timeoutMs / 1000}s (${lastError})`)
}

function appendLog(line: string) {
    backendLog.push(line)
    if (backendLog.length > 2000) backendLog = backendLog.slice(-1000)
    logListeners.forEach(sender => { if (!sender.isDestroyed()) sender.send('backend-log-line',line) })
}

// ─── flow-build lifecycle ─────────────────────────────────────────────────────

async function startFlowBuild(): Promise<number> {
    // Developer-only qualification switch; packaged applications never honor it.
    const stagedResources=!app.isPackaged ? process.env.FLOW_DEV_RUNTIME_RESOURCES : undefined;
    const launch=backendLaunch({packaged:app.isPackaged || !!stagedResources,resourcesPath:stagedResources || process.resourcesPath,
        electronDirectory:__dirname,platform:process.platform,environment:process.env});

    const port = await findFreePort()

    appendLog(`[main] Spawning flow-build on port ${port} with ${launch.python}`)

    const {synthesisYosysPath, synthesisVivadoPath} = loadPreferences()
    flowBuildProcess = spawn(launch.python, [launch.entry, '--port', String(port)], {
        cwd: launch.cwd,
        env: { ...launch.env,
            YOWASP_CACHE_DIR: process.env.YOWASP_CACHE_DIR || path.join(app.getPath('userData'), 'synthesis-cache'),
            ...(typeof synthesisYosysPath === 'string' && synthesisYosysPath ? {FLOW_SYNTH_YOSYS: synthesisYosysPath} : {}),
            ...(typeof synthesisVivadoPath === 'string' && synthesisVivadoPath ? {FLOW_VIVADO: synthesisVivadoPath} : {}),
        },
    })
    flowBuildProcess.on('error',error=>appendLog(`[main] Backend launch failed: ${error.message}`));

    flowBuildProcess.stdout?.on('data', (d: Buffer) => {
        d.toString().split('\n').filter(Boolean).forEach(appendLog)
    })
    flowBuildProcess.stderr?.on('data', (d: Buffer) => {
        d.toString().split('\n').filter(Boolean).forEach(appendLog)
    })
    flowBuildProcess.on('exit', (code) => {
        appendLog(`[main] flow-build exited with code ${code}`)
        flowBuildProcess = null
    })

    try {
        await waitForBackend(port, process.env.GITHUB_ACTIONS ? 90_000 : 30_000)
        appendLog(`[main] flow-build ready on port ${port}`)
    } catch (err: any) {
        if (process.env.GITHUB_ACTIONS) console.error(backendLog.slice(-25).join('\n'))
        flowBuildProcess?.kill('SIGTERM');
        throw err;
    }

    return port
}

// ─── Preferences ──────────────────────────────────────────────────────────────

function prefsPath(): string {
    return path.join(app.getPath('userData'), 'preferences.json')
}

function loadPreferences(): Record<string, unknown> {
    try {
        return JSON.parse(fs.readFileSync(prefsPath(), 'utf8'))
    } catch {
        return {}
    }
}

function savePreferences(prefs: Record<string, unknown>) {
    fs.mkdirSync(path.dirname(prefsPath()), { recursive: true })
    fs.writeFileSync(prefsPath(), JSON.stringify(prefs, null, 2), 'utf8')
}

// ─── IPC Handlers ────────────────────────────────────────────────────────────

let stopTerminal=()=>{};
function registerIPC() {
    stopTerminal=registerTerminal(()=>mainWindow);
    // Port (synchronous — preload reads this at init time)
    ipcMain.on('get-api-port', (event) => {
        event.returnValue = flowBuildPort
    })

    // Backend log
    ipcMain.handle('get-backend-log', () => backendLog.join('\n'))
    ipcMain.on('subscribe-backend-log', ({sender}) => {
        // The panel remounts on every project switch. Subscribe each window once.
        if (logListeners.has(sender)) return
        logListeners.add(sender)
        sender.once('destroyed', () => logListeners.delete(sender))
    })

    // Filesystem
    ipcMain.handle('project-git-hash', (_e, project:string) => projectGitHash(project));
    ipcMain.handle('list-saved-runs', (_e, project: string) => listSavedRuns(project));
    ipcMain.handle('read-saved-run', (_e, directory: string) => readSavedRun(directory));
    ipcMain.handle('create-example-project', async (_e, name: string, content: string) => {
        const result = await dialog.showOpenDialog(mainWindow!, {properties: ['openDirectory', 'createDirectory'],
            title: `Choose a parent folder for a new ${name} project copy`});
        return result.canceled ? null : createExampleProject(result.filePaths[0], name, content);
    });
    ipcMain.handle('save-project-run', (_e, project: string, testId: string, files: Record<string, string>) => saveProjectRun(project, testId, files));
    ipcMain.handle('save-script-run', async (_e, files: Record<string, string>) => {
        const result = await dialog.showOpenDialog(mainWindow!, {
            properties: ['openDirectory', 'createDirectory'], title: 'Choose this test’s run folder — a new run subfolder will be created',
        });
        return result.canceled ? null : saveScriptRunFiles(result.filePaths[0], files);
    });
    ipcMain.handle('list-project-entries', (_e, root: string, relative: string) => listProjectEntries(root, relative));
    ipcMain.handle('read-project-text', (_e, root: string, relative: string) => readProjectText(root, relative));
    ipcMain.handle('explorer-operation', (_e, root, operation, protectedPaths) => explorerOperation(root, operation, protectedPaths));
    ipcMain.handle('read-file', (_e, filePath: string) =>
        fs.promises.readFile(filePath, 'utf8'))

    ipcMain.handle('write-file', (_e, filePath: string, content: string) => {
        fs.mkdirSync(path.dirname(filePath), { recursive: true })
        return fs.promises.writeFile(filePath, content, 'utf8')
    })

    ipcMain.handle('list-directory', async (_e, dirPath: string) => {
        try {
            return await fs.promises.readdir(dirPath)
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
            throw error
        }
    })

    ipcMain.handle('ensure-directory', (_e, dirPath: string) =>
        fs.promises.mkdir(dirPath, { recursive: true }))

    ipcMain.handle('delete-file', (_e, filePath: string) =>
        fs.promises.unlink(filePath))

    // Dialogs
    ipcMain.handle('open-project-dialog', async () => {
        const result = await dialog.showOpenDialog(mainWindow!, {
            properties: ['openDirectory', 'createDirectory'],
            title: 'Open Flow Project',
        })
        return result.canceled ? null : result.filePaths[0]
    })

    ipcMain.handle('open-directory-dialog', async (_e, initialPath?: string) => {
        const result = await dialog.showOpenDialog(mainWindow!, {
            defaultPath: initialPath,
            properties: ['openDirectory', 'createDirectory'],
            title: 'Open Folder',
        })
        return result.canceled ? null : result.filePaths[0]
    })

    ipcMain.handle('open-file-dialog', async (_e, options: { filters?: Electron.FileFilter[] } = {}) => {
        const result = await dialog.showOpenDialog(mainWindow!, {
            properties: ['openFile'],
            filters: options.filters ?? [{ name: 'Flow Project', extensions: ['flow', 'json'] }],
            title: 'Open Project',
        })
        return result.canceled ? null : result.filePaths[0]
    })

    ipcMain.handle('save-file-dialog', async (_e, defaultName: string) => {
        const result = await dialog.showSaveDialog(mainWindow!, {
            defaultPath: defaultName,
            title: 'Save File',
        })
        return result.canceled ? null : result.filePath
    })

    ipcMain.handle('confirm-dialog', async (_e, message: string) => {
        const result = await dialog.showMessageBox(mainWindow!, {
            type: 'warning',
            buttons: ['Cancel', 'OK'],
            defaultId: 1,
            message,
        })
        return result.response === 1
    })

    // Preferences
    ipcMain.handle('get-preferences', () => loadPreferences())
    ipcMain.handle('set-preferences', (_e, partial: Record<string, unknown>) => {
        if ('synthesisVivadoPath' in partial) partial.synthesisVivadoPath = validateSynthesisPath(partial.synthesisVivadoPath)
        if ('synthesisYosysPath' in partial) partial.synthesisYosysPath = validateSynthesisPath(partial.synthesisYosysPath)
        const current = loadPreferences()
        savePreferences({ ...current, ...partial })
        if (partial.theme === 'dark' || partial.theme === 'light') nativeTheme.themeSource = partial.theme
    })

    // Backend restart
    ipcMain.handle('restart-backend', async () => {
        if (flowBuildProcess) {
            appendLog('[main] Restarting flow-build...')
            flowBuildProcess.kill('SIGTERM')
            await new Promise<void>(resolve => {
                const p = flowBuildProcess
                if (p) {
                    p.once('exit', () => resolve())
                    setTimeout(resolve, 3000)
                } else {
                    resolve()
                }
            })
            flowBuildProcess = null
        }
        flowBuildPort = await startFlowBuild()
        appendLog(`[main] flow-build restarted on port ${flowBuildPort}`)
        return flowBuildPort
    })

    // System
    ipcMain.handle('get-app-version', () => app.getVersion())
    ipcMain.handle('get-platform', () => process.platform)
    ipcMain.handle('open-external', (_e, url: string) => shell.openExternal(url))
}

// ─── Window ───────────────────────────────────────────────────────────────────

const iconPath = path.join(__dirname, '..', process.env['VITE_DEV_SERVER_URL'] ? 'public' : 'dist', 'branding', 'icon.png')

function createWindow() {
    const theme = loadPreferences().theme
    nativeTheme.themeSource = theme === 'dark' || theme === 'light' ? theme : 'system'
    mainWindow = new BrowserWindow({
        icon: iconPath,
        width: 1600,
        height: 960,
        minWidth: 900,
        minHeight: 600,
        backgroundColor: nativeTheme.shouldUseDarkColors ? '#1e1e1e' : '#f8f7f4',
        titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
        trafficLightPosition: process.platform === 'darwin' ? { x: 16, y: 13 } : undefined,
        webPreferences: {
            preload: path.join(__dirname, 'preload.js'),
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: false, // needed for preload to use ipcRenderer.sendSync
        },
    })

    mainWindow.webContents.setWindowOpenHandler(()=>({action:'deny'}));
    mainWindow.webContents.on('will-navigate',(event,url)=>{
        if (url!==mainWindow?.webContents.getURL()) event.preventDefault();
    });
    mainWindow.webContents.on('did-start-navigation',(_event,_url,inPlace,main)=>{
        if (main && !inPlace) stopTerminal();
    });
    mainWindow.webContents.on('render-process-gone',()=>stopTerminal());
    mainWindow.on('closed',()=>stopTerminal());

    // Chromium blocks renderer confirmation dialogs during beforeunload.
    mainWindow.webContents.on('will-prevent-unload', event => {
        if (!mainWindow) return
        const choice = dialog.showMessageBoxSync(mainWindow, {
            type: 'warning', buttons: ['Keep editing', 'Discard changes'], defaultId: 0, cancelId: 0,
            message: 'Discard unsaved changes to this example?',
        })
        if (choice === 1) event.preventDefault()
    })

    const devServerUrl = app.isPackaged ? undefined : process.env['VITE_DEV_SERVER_URL']
    if (devServerUrl) {
        mainWindow.loadURL(devServerUrl)
        mainWindow.webContents.openDevTools()
    } else {
        mainWindow.loadFile(path.join(__dirname, '..', 'dist', 'index.html'))
    }

    mainWindow.on('closed', () => { mainWindow = null })
}

// ─── App lifecycle ────────────────────────────────────────────────────────────

app.whenReady().then(async () => {
    if (process.platform === 'darwin') app.dock?.setIcon(iconPath)
    registerIPC()
    flowBuildPort = await startFlowBuild()
    createWindow()

    app.on('activate', () => {
        if (BrowserWindow.getAllWindows().length === 0) createWindow()
    })
}).catch(error => {
    appendLog(`[main] Startup failed: ${String(error)}`);
    dialog.showErrorBox('Flow could not start its hardware backend', String(error));
    app.quit();
})

app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
})

app.on('before-quit', () => {
    stopTerminal()
    if (flowBuildProcess) {
        appendLog('[main] Stopping flow-build...')
        flowBuildProcess.kill('SIGTERM')
        flowBuildProcess = null
    }
})
