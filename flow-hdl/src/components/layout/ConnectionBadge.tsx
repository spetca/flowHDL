import React, { useCallback, useEffect, useRef, useState } from 'react'
import { RotateCw } from 'lucide-react'
import {API_BASE} from '../../lib/ApiBase.ts'

type Status = 'checking' | 'ok' | 'error'

const POLL_MS = 10_000

const ConnectionBadge = ({ noDragStyle }: { noDragStyle?: React.CSSProperties }) => {
    const [status, setStatus] = useState<Status>('checking')
    const [restarting, setRestarting] = useState(false)
    const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

    const check = useCallback(async () => {
        if (!window.electronAPI) return
        const base = API_BASE
        try {
            const r = await fetch(`${base}/health/`, {signal: AbortSignal.timeout(4000), cache:'no-store'})
            if (base === API_BASE) setStatus(r.ok ? 'ok' : 'error')
        } catch {
            if (base === API_BASE) setStatus('error')
        }
    }, [])

    useEffect(() => {
        check()
        timerRef.current = setInterval(check, POLL_MS)
        return () => { if (timerRef.current) clearInterval(timerRef.current) }
    }, [check])

    const restart = useCallback(async () => {
        if (!window.electronAPI?.restartBackend) return
        setRestarting(true)
        setStatus('checking')
        try {
            await window.electronAPI.restartBackend()
            await check()
        } catch {
            setStatus('error')
        } finally {
            setRestarting(false)
        }
    }, [check])

    if (!window.electronAPI) return null

    const dot = status === 'ok'
        ? 'bg-emerald-500'
        : status === 'error'
        ? 'bg-red-500 animate-pulse'
        : 'bg-amber-400 animate-pulse'

    const label = restarting ? 'Restarting…' : status === 'ok' ? 'Local' : status === 'error' ? 'Disconnected' : 'Checking…'
    const labelColor = status === 'ok' ? 'text-gray-500' : status === 'error' ? 'text-red-400' : 'text-amber-400'

    return (
        <div className="flex items-center gap-1.5" style={noDragStyle}>
            <span className={`w-1.5 h-1.5 rounded-full flex-shrink-0 ${dot}`} />
            <span role="status" aria-label="Backend connection" className={`text-[8px] font-bold uppercase tracking-widest ${labelColor}`}>{label}</span>
            {status === 'error' && !restarting && (
                <button
                    onClick={restart}
                    title="Restart flow-build"
                    className="ml-0.5 p-0.5 text-gray-600 hover:text-cyan transition-colors"
                >
                    <RotateCw className="w-3 h-3" />
                </button>
            )}
        </div>
    )
}

export default ConnectionBadge
