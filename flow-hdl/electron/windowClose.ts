import {app, dialog, ipcMain, type BrowserWindow, type IpcMainEvent} from 'electron'
import {randomUUID} from 'node:crypto'

/** Native close and Quit must wait for the same save/discard decision as a project switch. */
export function guardWindowClose(window: BrowserWindow, editorFrame: (frame: Electron.WebFrameMain | null) => boolean) {
    const web = window.webContents
    let quitting = false
    let approved = false
    let pending: string | undefined
    let timeout: ReturnType<typeof setTimeout> | undefined

    function requestQuit() { quitting = true }
    function finish(allow: boolean) {
        clearTimeout(timeout)
        pending = undefined
        if (!allow) {
            quitting = false
            return
        }
        approved = true
        if (quitting) app.quit()
        else window.close()
    }
    function receive(event: IpcMainEvent, id: string, allow: boolean) {
        if (event.sender !== web || !editorFrame(event.senderFrame) || !pending || id !== pending) return
        finish(allow === true)
    }
    function confirmDiscard(message: string) {
        return dialog.showMessageBoxSync(window, {
            type: 'warning', buttons: ['Keep editing', 'Discard changes'], defaultId: 0, cancelId: 0, message,
        }) === 1
    }

    app.on('before-quit', requestQuit)
    ipcMain.on('close-result', receive)
    window.on('close', event => {
        if (approved || web.isCrashed() || !editorFrame(web.mainFrame)) return
        event.preventDefault()
        if (pending) return
        pending = randomUUID()
        web.send('before-close', pending)
        timeout = setTimeout(() => {
            finish(confirmDiscard('The editor has not confirmed that it saved your work. Discard unsaved changes?'))
        }, 60_000)
    })
    // Reload can bypass the native close event. Retain the renderer's dirty guard.
    web.on('will-prevent-unload', event => {
        if (approved || confirmDiscard('Discard unsaved changes?')) event.preventDefault()
    })
    window.on('closed', () => {
        clearTimeout(timeout)
        app.off('before-quit', requestQuit)
        ipcMain.off('close-result', receive)
    })
}
