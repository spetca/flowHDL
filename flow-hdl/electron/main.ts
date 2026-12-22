import {PathAccess} from './pathAccess'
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
import {randomBytes} from 'node:crypto'
import { fileURLToPath, pathToFileURL } from 'url'

// ESM polyfill for __dirname
const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)

// ─── State ────────────────────────────────────────────────────────────────────

let mainWindow: BrowserWindow | null = null
let flowBuildProcess: ChildProcess | null = null
let flowBuildPort = 3000
let backendToken = ''
const devUrl = app.isPackaged ? undefined : process.env.VITE_DEV_SERVER_URL
const editorUrl = new URL(devUrl || pathToFileURL(path.join(__dirname,'..','dist','index.html')).href)
function editorFrame(frame: Electron.WebFrameMain | null | undefined) {
    if (!mainWindow || !frame || frame !== mainWindow.webContents.mainFrame) return false
    try { return new URL(frame.url).href.split('#')[0] === editorUrl.href.split('#')[0] }
    catch { return false }
}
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
            const res = await fetch(`http://127.0.0.1:${port}/health/`, {headers:{Authorization:'Bearer '+backendToken}, redirect:'error',signal: AbortSignal.timeout(2000)})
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
    backendToken = randomBytes(32).toString('hex')

    appendLog(`[main] Spawning flow-build on port ${port} with ${launch.python}`)

    const {synthesisYosysPath, synthesisVivadoPath} = loadPreferences()
    flowBuildProcess = spawn(launch.python, [launch.entry, '--port', String(port)], {
        cwd: launch.cwd,
        env: { ...launch.env, FLOW_API_TOKEN: backendToken, FLOW_UI_ORIGIN: editorUrl.origin,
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
    const child = flowBuildProcess
    child.on('exit', (code) => {
        if (child !== flowBuildProcess) return
        backendToken = ''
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
    const access = new PathAccess()
    const recent = loadPreferences().recentProjects
    const trusted=(event:Electron.IpcMainEvent|Electron.IpcMainInvokeEvent)=>
        event.sender===mainWindow?.webContents && editorFrame(event.senderFrame)
    const handle=(channel:string, listener:Parameters<typeof ipcMain.handle>[1])=>
        ipcMain.handle(channel,(event,...args)=>{
            if(!trusted(event)) throw Error('Untrusted editor frame')
            const file = args[0]
            if (channel === 'read-file' && Array.isArray(recent) && recent.includes(file) &&
                typeof file === 'string' && path.isAbsolute(file) && /\.flow$/i.test(file) && fs.lstatSync(file).isFile())
                access.file(file)
            if (['read-file','write-file','delete-file','project-git-hash','list-saved-runs','save-project-run'].includes(channel))
                args[0] = access.check(args[0])
            if (['list-directory','ensure-directory','list-project-entries','explorer-operation','read-saved-run'].includes(channel))
                args[0] = access.check(args[0], true)
            if (channel === 'read-project-text') access.check(path.resolve(args[0],args[1]))
            return listener(event,...args)
        })
    stopTerminal=registerTerminal(()=>mainWindow);
    // Port (synchronous — preload reads this at init time)
    ipcMain.on('get-api-port', (event) => {
        event.returnValue = trusted(event) ? flowBuildPort : null
    })

    // Backend log
    handle('get-backend-log', () => backendLog.join('\n'))
    ipcMain.on('subscribe-backend-log', event => {
        if(!trusted(event)) return
        const {sender}=event
        // The panel remounts on every project switch. Subscribe each window once.
        if (logListeners.has(sender)) return
        logListeners.add(sender)
        sender.once('destroyed', () => logListeners.delete(sender))
    })

    // Filesystem
    handle('project-git-hash', (_e, project:string) => projectGitHash(project));
    handle('list-saved-runs', (_e, project: string) => listSavedRuns(project));
    handle('read-saved-run', (_e, directory: string) => readSavedRun(directory));
    handle('create-example-project', async (_e, name: string, content: string) => {
        const result = await dialog.showOpenDialog(mainWindow!, {properties: ['openDirectory', 'createDirectory'],
            title: `Choose a parent folder for a new ${name} project copy`});
        return result.canceled ? null : access.file(await createExampleProject(result.filePaths[0], name, content));
    });
    handle('save-project-run', (_e, project: string, testId: string, files: Record<string, string>) => saveProjectRun(project, testId, files));
    handle('save-script-run', async (_e, files: Record<string, string>) => {
        const result = await dialog.showOpenDialog(mainWindow!, {
            properties: ['openDirectory', 'createDirectory'], title: 'Choose this test’s run folder — a new run subfolder will be created',
        });
        return result.canceled ? null : saveScriptRunFiles(result.filePaths[0], files);
    });
    handle('list-project-entries', (_e, root: string, relative: string) => listProjectEntries(root, relative));
    handle('read-project-text', (_e, root: string, relative: string) => readProjectText(root, relative));
    handle('explorer-operation', (_e, root, operation, protectedPaths) => explorerOperation(root, operation, protectedPaths));
    handle('read-file', (_e, filePath: string) =>
        fs.promises.readFile(filePath, 'utf8'))

    handle('write-file', (_e, filePath: string, content: string) => {
        fs.mkdirSync(path.dirname(filePath), { recursive: true })
        return fs.promises.writeFile(filePath, content, 'utf8')
    })

    handle('list-directory', async (_e, dirPath: string) => {
        try {
            return await fs.promises.readdir(dirPath)
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
            throw error
        }
    })

    handle('ensure-directory', (_e, dirPath: string) =>
        fs.promises.mkdir(dirPath, { recursive: true }))

    handle('delete-file', (_e, filePath: string) =>
        fs.promises.unlink(filePath))

    // Dialogs
    handle('open-project-dialog', async () => {
        const result = await dialog.showOpenDialog(mainWindow!, {
            properties: ['openDirectory', 'createDirectory'],
            title: 'Open Flow Project',
        })
        return result.canceled ? null : access.folder(result.filePaths[0])
    })

    handle('open-directory-dialog', async (_e, initialPath?: string) => {
        const result = await dialog.showOpenDialog(mainWindow!, {
            defaultPath: initialPath,
            properties: ['openDirectory', 'createDirectory'],
            title: 'Open Folder',
        })
        return result.canceled ? null : access.folder(result.filePaths[0])
    })

    handle('open-file-dialog', async (_e, options: { filters?: Electron.FileFilter[] } = {}) => {
        const result = await dialog.showOpenDialog(mainWindow!, {
            properties: ['openFile'],
            filters: options.filters ?? [{ name: 'Flow Project', extensions: ['flow', 'json'] }],
            title: 'Open Project',
        })
        return result.canceled ? null : access.file(result.filePaths[0])
    })

    handle('save-file-dialog', async (_e, defaultName: string) => {
        const result = await dialog.showSaveDialog(mainWindow!, {
            defaultPath: defaultName,
            title: 'Save File',
        })
        return result.canceled ? null : access.file(result.filePath)
    })

    handle('confirm-dialog', async (_e, message: string) => {
        const result = await dialog.showMessageBox(mainWindow!, {
            type: 'warning',
            buttons: ['Cancel', 'OK'],
            defaultId: 0,
            message,
        })
        return result.response === 1
    })

    // Preferences
    handle('get-preferences', () => loadPreferences())
    handle('set-preferences', (_e, partial: Record<string, unknown>) => {
        if ('synthesisVivadoPath' in partial) partial.synthesisVivadoPath = validateSynthesisPath(partial.synthesisVivadoPath)
        if ('synthesisYosysPath' in partial) partial.synthesisYosysPath = validateSynthesisPath(partial.synthesisYosysPath)
        const current = loadPreferences()
        if ('recentProjects' in partial) {
            if (!Array.isArray(partial.recentProjects)) throw Error('Expected recent project list')
            for (const file of partial.recentProjects) {
                if (Array.isArray(current.recentProjects) && current.recentProjects.includes(file)) continue
                access.check(file)
            }
        }
        savePreferences({ ...current, ...partial })
        if (partial.theme === 'dark' || partial.theme === 'light') nativeTheme.themeSource = partial.theme
    })

    // Backend restart
    handle('restart-backend', async () => {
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
    handle('get-app-version', () => app.getVersion())
    handle('get-platform', () => process.platform)
    handle('open-external', (_e, url: string) => {
        const target = new URL(url)
        if (target.protocol !== 'https:' || target.username || target.password) throw Error('Expected an HTTPS link')
        return shell.openExternal(target.href)
    })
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
            sandbox: true,
        },
    })

    // Inject credentials only on this editor's XHRs to the active loopback process.
    mainWindow.webContents.session.webRequest.onBeforeSendHeaders((details, done) => {
        if (backendToken && flowBuildProcess && details.resourceType === 'xhr' &&
            details.method !== 'OPTIONS' && details.webContentsId === mainWindow?.webContents.id &&
            details.url.startsWith('http://127.0.0.1:'+flowBuildPort+'/') && editorFrame(details.frame)) {
            details.requestHeaders.Authorization = 'Bearer '+backendToken
        }
        done({requestHeaders:details.requestHeaders})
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
