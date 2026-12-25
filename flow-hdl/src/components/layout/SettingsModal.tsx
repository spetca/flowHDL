import {useEffect, useRef, useState} from 'react'
import {X, CheckCircle, AlertCircle, Loader} from 'lucide-react'
import {useTheme} from '../../context/ThemeContext.tsx'
import {KEYBOARD_SHORTCUTS} from '../../lib/KeyboardShortcuts.ts'
import ParallelSettings from './ParallelSettings.tsx'
import {API_BASE} from '../../lib/ApiBase.ts'

type Props = {onClose: () => void}

export default function SettingsModal({onClose}: Props) {
    const {theme, setTheme, themeError} = useTheme()
    const [version, setVersion] = useState('')
    const [status, setStatus] = useState<'checking'|'ok'|'error'>('checking')
    const [latency, setLatency] = useState<number|null>(null)
    const [synthesisPath, setSynthesisPath] = useState('')
    const [vivadoPath, setVivadoPath] = useState('')
    const [message, setMessage] = useState('')
    const [saving, setSaving] = useState(false)
    const dialog = useRef<HTMLDivElement>(null)
    const checkBackend = async () => {
        setStatus('checking'); setLatency(null)
        const started=Date.now()
        try {const response=await fetch(API_BASE+'/health');setStatus(response.ok?'ok':'error');setLatency(Date.now()-started)}
        catch {setStatus('error')}
    }
    useEffect(()=>{
        const previous=document.activeElement
        dialog.current?.querySelector<HTMLButtonElement>('button')?.focus()
        const electron=window.electronAPI
        if(electron) {
            electron.getAppVersion().then(setVersion).catch(()=>{})
            electron.getPreferences().then(p=>{setSynthesisPath(p.synthesisYosysPath??'');setVivadoPath(p.synthesisVivadoPath??'')}).catch(error=>setMessage(String(error)))
        }
        void checkBackend()
        return ()=>{if(previous instanceof HTMLElement && previous.isConnected)previous.focus()}
    },[])
    const savePath=async()=>{
        if(!window.electronAPI) return
        setSaving(true);setMessage('')
        try {
            await window.electronAPI.setPreferences({synthesisYosysPath:synthesisPath, synthesisVivadoPath:vivadoPath})
            setMessage('Saved. Restart Flow to apply these paths.')
        } catch(error) {setMessage('Not saved: '+String(error))}
        finally {setSaving(false)}
    }
    return <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-sm">
        <div ref={dialog} role="dialog" aria-modal="true" aria-labelledby="settings-title"
            className="settings-dialog flex max-h-[85vh] w-[600px] max-w-full flex-col overflow-hidden rounded-xl border border-border bg-[var(--surface)] text-sm text-[var(--text)] shadow-2xl"
            onKeyDown={event=>{
                event.stopPropagation()
                if(event.key==='Escape') onClose()
                if(event.key==='Tab') {
                    const controls=Array.from(dialog.current?.querySelectorAll<HTMLElement>('button:not(:disabled),input:not(:disabled),select:not(:disabled),summary')??[])
                        .filter(item=>item.getClientRects().length>0)
                    const first=controls[0],last=controls.at(-1)
                    if(event.shiftKey && document.activeElement===first){event.preventDefault();last?.focus()}
                    else if(!event.shiftKey && document.activeElement===last){event.preventDefault();first?.focus()}
                }
            }}>
            <header className="flex shrink-0 items-center justify-between border-b border-border px-6 py-4">
                <h2 id="settings-title" className="text-lg font-semibold">Settings</h2>
                <button onClick={onClose} aria-label="Close settings" className="rounded p-2 hover:bg-[var(--raised)]"><X size={18}/></button>
            </header>
            <div className="overflow-y-auto px-6">
                <section className="settings-section">
                    <h3>Appearance</h3>
                    <label className="flex items-center justify-between gap-4">Color theme
                        <select aria-label="Color theme" value={theme} onChange={event=>setTheme(event.target.value==='light'?'light':'dark')}
                            className="rounded border border-border bg-[var(--sidebar)] px-3 py-2">
                            <option value="light">Light</option><option value="dark">Dark</option>
                        </select>
                    </label>
                    {themeError && <p role="alert" className="mt-3 text-xs text-[var(--danger)]">{themeError}</p>}
                    {!window.electronAPI && <p className="mt-2 text-xs text-[var(--muted)]">Theme changes last for this session. Use the desktop app to save preferences.</p>}
                </section>
                <ParallelSettings/>
                <section className="settings-section">
                    <h3>FPGA synthesis <span className="font-normal text-[var(--muted)]">· optional</span></h3>
                    {([
                        ['synthesis-path','Yosys',synthesisPath,setSynthesisPath],
                        ['vivado-path','Vivado',vivadoPath,setVivadoPath],
                    ] as const).map(([id,tool,value,update])=><div className="mt-3" key={id}>
                        <label htmlFor={id} className="block mb-2">{tool} executable</label>
                        <div className="flex gap-2">
                            <input id={id} value={value} disabled={saving}
                                onChange={event=>{update(event.target.value);setMessage('')}}
                                placeholder="Automatic discovery" className="min-w-0 flex-1 rounded border border-border bg-[var(--sidebar)] px-3 py-2 font-mono text-xs"/>
                            <button disabled={!window.electronAPI||saving} aria-label={'Browse for '+tool} className="settings-button" onClick={async()=>{
                                try {const selected=await window.electronAPI?.openFileDialog();if(selected){update(selected);setMessage('')}}
                                catch(error){setMessage(String(error))}
                            }}>Browse…</button>
                        </div>
                    </div>)}
                    <p className="mt-2 text-xs leading-relaxed text-[var(--muted)]">Choose the executable file or leave the field blank for automatic discovery. For local Vivado runs on Linux, choose bin/vivado. Restart Flow after saving.</p>
                    <button disabled={!window.electronAPI||saving} onClick={savePath} className="settings-button mt-3 text-cyan">{saving?'Saving…':'Save synthesis paths'}</button>
                    {message && <p role="status" className="mt-3 break-words text-xs leading-relaxed">{message}</p>}
                    {!window.electronAPI && <p className="mt-2 text-xs text-[var(--muted)]">Tool paths are configured in the desktop app.</p>}
                </section>
                <section className="settings-section">
                    <h3>Local backend</h3>
                    <div className="flex items-center gap-3">
                        {status==='checking'?<Loader size={16} className="animate-spin"/>:status==='ok'?<CheckCircle size={16} className="text-[var(--wave)]"/>:<AlertCircle size={16} className="text-[var(--danger)]"/>}
                        <span className="flex-1">{status==='checking'?'Checking…':status==='ok'?'Connected':'Unavailable'}{latency!==null?' · '+latency+' ms':''}</span>
                        <button onClick={()=>void checkBackend()} className="settings-button">Test Connection</button>
                    </div>
                    <p className="mt-2 break-all font-mono text-xs text-[var(--muted)]">{API_BASE}</p>
                </section>
                <details className="settings-section">
                    <summary className="cursor-pointer font-semibold">Keyboard shortcuts</summary>
                    <dl className="mt-3 space-y-3">{KEYBOARD_SHORTCUTS.map(({key,description})=><div key={key} className="flex items-start justify-between gap-4 text-xs">
                        <dt>{description}</dt><dd><kbd className="whitespace-nowrap rounded border border-border bg-[var(--sidebar)] px-2 py-1">{key}</kbd></dd>
                    </div>)}</dl>
                </details>
            </div>
            <footer className="shrink-0 border-t border-border px-6 py-3 text-xs text-[var(--muted)]">Flow HDL{version?' · '+version:''}</footer>
        </div>
    </div>
}
