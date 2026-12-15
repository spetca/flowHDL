import {lazy,Suspense,useEffect,useRef,useState} from 'react'
import {ChevronDown,ChevronUp,Terminal,ScrollText} from 'lucide-react'
import type {terminalSignals} from '../../lib/TerminalSignals.ts'
const TerminalPanel=lazy(()=>import('./TerminalPanel.tsx'))

const BackendLogPanel = ({project,signals}:{project:string|null;signals:ReturnType<typeof terminalSignals>}) => {
    const [active,show]=useState<'terminal'|'log'|null>(null)
    const [running,start]=useState(false)
    const [height,resize]=useState(280)
    const open=active==='log'
    const terminal=window.electronAPI?.terminal
    const toggle=()=>{start(true);show(v=>v==='terminal'?null:'terminal')}
    useEffect(()=>{
        const shortcut=(e:KeyboardEvent)=>{
            if (terminal && e.ctrlKey && !e.altKey && !e.shiftKey && e.code==='Backquote'){
                e.preventDefault();e.stopPropagation();toggle()
            }
        }
        window.addEventListener('keydown',shortcut,true)
        return ()=>window.removeEventListener('keydown',shortcut,true)
    },[terminal])
    const [lines, setLines] = useState<string[]>([])
    const scrollRef = useRef<HTMLDivElement>(null)

    useEffect(() => {
        if (!window.electronAPI) return
        // Load existing log
        window.electronAPI.getBackendLog().then(log => {
            if (log) setLines(log.split('\n').filter(Boolean))
        })
        // Stream new lines
        const unsub = window.electronAPI.onBackendLog(line => {
            setLines(prev => {
                const next = [...prev, line]
                return next.length > 1000 ? next.slice(-500) : next
            })
        })
        return unsub
    }, [])

    useEffect(() => {
        if (open && scrollRef.current) {
            scrollRef.current.scrollTop = scrollRef.current.scrollHeight
        }
    }, [lines, open])

    if (!window.electronAPI) return null

    const adjust=(value:number)=>resize(Math.max(150,Math.min(innerHeight*0.65,value)))
    return <section className="relative shrink-0 border-t border-border bg-[var(--surface)] text-[var(--text)]" aria-label="Bottom panel">
        {active && <div role="separator" aria-label="Resize bottom panel" aria-orientation="horizontal" tabIndex={0}
            className="absolute inset-x-0 -top-1 z-20 h-1.5 cursor-ns-resize hover:bg-cyan/50"
            onKeyDown={e=>{if(['ArrowUp','ArrowDown'].includes(e.key)){e.preventDefault();adjust(height+(e.key==='ArrowUp'?20:-20))}}}
            onPointerDown={e=>e.currentTarget.setPointerCapture(e.pointerId)}
            onPointerMove={e=>{if(e.currentTarget.hasPointerCapture(e.pointerId))adjust(innerHeight-e.clientY-32)}}/>}
        <div className="flex h-8 items-stretch gap-5 px-4 text-xs text-[var(--muted)]">
            {terminal && <button aria-expanded={active==='terminal'} aria-keyshortcuts="Control+`" title="Toggle terminal (Ctrl + `)"
                className={`flex items-center gap-2 ${active==='terminal'?'border-b-2 border-cyan text-[var(--text)]':''}`} onClick={toggle}>
                <Terminal size={14}/>Terminal{running && active!=='terminal' && <span aria-label="Terminal hidden" className="h-1.5 w-1.5 rounded-full bg-cyan"/>}</button>}
            <button aria-expanded={open} onClick={()=>show(open?null:'log')} className={`flex items-center gap-2 ${open?'border-b-2 border-cyan text-[var(--text)]':''}`}>
                <ScrollText size={14}/>Backend Log</button>
            <button className="ml-auto" aria-label={active?'Hide panel':'Show panel'} onClick={()=>show(active?null:running?'terminal':'log')}>
                {active?<ChevronDown size={16}/>:<ChevronUp size={16}/>}</button>
        </div>
        {open && <div style={{height,maxHeight:'65vh'}} ref={scrollRef} className="overflow-y-auto px-4 py-2 font-mono text-xs">
            {lines.length===0 ? 'No log output yet' : lines.map((line,i)=>
                <div key={i} className={/error/i.test(line)?'text-red-400':line.includes('ready')?'text-emerald-500':''}>{line}</div>)}
        </div>}
        {running && <div style={{height,maxHeight:'65vh'}} hidden={active!=='terminal'}>
            <Suspense fallback={<p>Loading terminal…</p>}>
                <TerminalPanel project={project} signals={signals} visible={active==='terminal'} close={()=>{show(null);start(false)}}/>
            </Suspense>
        </div>}
    </section>
}
export default BackendLogPanel
