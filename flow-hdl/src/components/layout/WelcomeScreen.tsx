import OpenDocs from "./OpenDocs.tsx";
import React, { useEffect, useState } from 'react'
import { FolderOpen, FilePlus, Cpu, Clock, ChevronLeft, FolderClosed } from 'lucide-react'

type ExampleEntry = {
    id: string
    name: string
    description: string
    count: number
}

type Props = {
    onNew: (name: string, folderPath: string) => Promise<void>
    onOpen: () => Promise<void>
    examples: ExampleEntry[]
    modules: ExampleEntry[]
    onExample: (index: number, standalone: boolean) => Promise<void>
    onOpenRecent: (path: string) => Promise<void>
}

type Step = 'home' | 'new'

const VERILOG_ID = /^[a-zA-Z_][a-zA-Z0-9_]*$/

const tabs = ['Recent', 'Examples', 'Modules'] as const
type ProjectTab = typeof tabs[number]

const WelcomeScreen = ({ onNew, onOpen, examples, modules, onExample, onOpenRecent }: Props) => {
    const [step, setStep] = useState<Step>('home')
    const [projectName, setProjectName] = useState('my_project')
    const [folderPath, setFolderPath] = useState<string | null>(null)
    const [opening, setOpening] = useState<string | null>(null)
    const [tab, setTab] = useState<ProjectTab | null>(null)
    const [search, setSearch] = useState('')
    const [error, setError] = useState('')
    const [recentProjects, setRecentProjects] = useState<string[]>([])

    useEffect(() => {
        if (!window.electronAPI) return
        window.electronAPI.getPreferences().then(p => {
            setRecentProjects((p.recentProjects ?? []).slice(0, 8))
        }).catch(() => setError('Could not read recent projects.'))
    }, [])

    const active = tab ?? (recentProjects.length ? 'Recent' : 'Examples')
    const select = (next: ProjectTab) => {
        setTab(next)
        setSearch('')
        setError('')
    }
    const normalize = (text:string) => text.toLowerCase().replace(/[_-]/g,' ')
    const matches = (text:string) => normalize(search).trim().split(/\s+/).every(word => normalize(text).includes(word))
    const projects = recentProjects.filter(matches)
    const entries = active === "Modules" ? modules : examples
    const filtered = entries.map((example,index) => ({...example,index}))
        .filter(item => matches(item.name+' '+item.description))
        .sort((a,b) => a.name.localeCompare(b.name))


    const pickFolder = async () => {
        if (!window.electronAPI) return
        const fp = await window.electronAPI.openProjectDialog()
        if (fp) setFolderPath(fp)
    }

    const nameValid = VERILOG_ID.test(projectName)
    const canCreate = nameValid && !!folderPath

    if (opening) return <div className="grid h-screen place-items-center bg-[var(--canvas)] text-[var(--text)]" role="status">
        Opening {opening}…
    </div>

    if (step === 'new') {
        return (
            <div aria-label="New project screen" className="w-full h-screen overflow-y-auto overflow-x-hidden bg-[var(--canvas)]">
              <div className="min-h-full flex flex-col items-center justify-center px-6 py-12">
                <div className="w-full max-w-[420px]">
                    {/* Back */}
                    <button
                        onClick={() => setStep('home')}
                        className="flex items-center gap-1.5 text-[9px] text-gray-600 hover:text-gray-400 transition-colors mb-6 uppercase tracking-widest font-bold"
                    >
                        <ChevronLeft className="w-3 h-3" /> Back
                    </button>

                    <div className="text-[13px] font-bold text-white mb-6 uppercase tracking-[0.2em]">New Project</div>

                    <div className="flex flex-col gap-4">
                        {/* Project name */}
                        <div>
                            <label className="block text-[8px] font-bold uppercase tracking-[0.2em] text-gray-600 mb-1.5">Project Name</label>
                            <input
                                autoFocus
                                value={projectName}
                                onChange={e => setProjectName(e.target.value.replace(/[^a-zA-Z0-9_]/g, ''))}
                                className={`w-full text-[11px] font-mono bg-black/30 border rounded px-3 py-2 focus:outline-none transition-colors ${
                                    projectName && !nameValid
                                        ? 'border-red-500/60 text-red-400 focus:border-red-500'
                                        : 'border-border text-gray-200 focus:border-cyan/50'
                                }`}
                                placeholder="my_project"
                                spellCheck={false}
                            />
                            {projectName && !nameValid && (
                                <p className="mt-1 text-[8px] text-red-400">Must start with a letter or underscore, letters/digits/underscores only</p>
                            )}
                        </div>

                        {/* Location */}
                        <div>
                            <label className="block text-[8px] font-bold uppercase tracking-[0.2em] text-gray-600 mb-1.5">Location</label>
                            <button
                                onClick={pickFolder}
                                className="w-full flex items-center gap-2.5 px-3 py-2 bg-black/30 border border-border rounded hover:border-gray-600 transition-colors text-left"
                            >
                                <FolderClosed className="w-3.5 h-3.5 text-gray-600 flex-shrink-0" />
                                <span className={`text-[9px] font-mono truncate ${folderPath ? 'text-gray-300' : 'text-gray-600'}`}>
                                    {folderPath ?? 'Choose folder…'}
                                </span>
                            </button>
                            {folderPath && nameValid && (
                                <p className="mt-1 text-[8px] text-gray-600 font-mono truncate">
                                    Will create: {folderPath}/{projectName}/
                                </p>
                            )}
                        </div>

                        {error && <p role="alert" className="text-red-400 text-sm">{error}</p>}
                        <button
                            onClick={async () => {
                                if (!canCreate) return
                                setOpening(projectName)
                                setError('')
                                try { await onNew(projectName, folderPath!) }
                                catch (reason) { setOpening(null); setError('Could not create project. '+String(reason)) }
                            }}
                            disabled={!canCreate}
                            className="mt-2 w-full py-2.5 rounded text-[10px] font-bold uppercase tracking-widest transition-all disabled:opacity-30 disabled:cursor-not-allowed bg-cyan/10 border border-cyan/30 text-cyan hover:bg-cyan/20 hover:border-cyan/50"
                        >
                            Create Project
                        </button>
                    </div>
                </div>
              </div>
            </div>
        )
    }

    return (
        <div aria-label="Welcome screen" className="w-full h-screen overflow-y-auto overflow-x-hidden bg-[var(--canvas)]">
          <div className="min-h-full flex flex-col items-center px-6 py-8">
            {/* Brand */}
            <div className="flow-brand mb-6">
                <img alt="FlowHDL" className="flow-wordmark" src="./branding/flowhdl.svg" width={180} height={32} />
                <span>graph based hdl</span>
            </div>

            {/* Main actions */}
            <div className="flex flex-wrap justify-center gap-4 mb-6">
                <ActionCard
                    icon={<FilePlus className="w-5 h-5" />}
                    label="New Project"
                    description="Create a project folder"
                    onClick={() => {setError('');setStep('new')}}
                    accent="cyan"
                />
                <ActionCard
                    icon={<FolderOpen className="w-5 h-5" />}
                    label="Open Project"
                    description="Load a .flow file"
                    onClick={async () => {
                        setError('')
                        try {await onOpen()} catch (reason) {setError('Could not open project. '+String(reason))}
                    }}
                    accent="gray"
                />
            </div>

            <section className="w-full max-w-[640px]">
                <div role="tablist" aria-label="Projects" className="sticky top-0 z-10 bg-[var(--canvas)] flex gap-6 border-b border-border">
                    {tabs.map(label =>
                        <button key={label} role="tab" id={'tab-'+label} aria-controls="project-list"
                            aria-selected={active===label} tabIndex={active===label ? 0 : -1}
                            onKeyDown={event => {
                                if (!['ArrowRight','ArrowLeft'].includes(event.key)) return
                                event.preventDefault()
                                const next = tabs[(tabs.indexOf(label) + (event.key==='ArrowRight' ? 1 : -1) + tabs.length) % tabs.length]
                                select(next)
                                document.getElementById('tab-'+next)?.focus()
                            }}
                            onClick={() => select(label)}
                            className={'flex items-center gap-2 py-3 text-sm border-b-2 '+(active===label ? 'border-cyan text-white' : 'border-transparent text-[var(--muted)] hover:text-white')}>
                            {label==='Recent' ? <Clock size={15}/> : <Cpu size={15}/>}
                            {label}
                        </button>)}
                </div>
                <div role="tabpanel" id="project-list" aria-labelledby={'tab-'+active}>
                    <input type="search" aria-label={'Search '+active} value={search} onChange={event => setSearch(event.target.value)}
                        className="sticky top-11 w-full rounded border border-border bg-[var(--surface)] px-3 py-2 mt-3 text-sm text-[var(--text)] focus:border-cyan"
                        placeholder={active==='Recent' ? 'Search project names and folders' : 'Search '+active.toLowerCase()+' by name or description'} />
                    {error && <p className="text-red-400 text-sm my-3" role="alert">{error}</p>}
                    {active!=='Recent' ? <>
                        <p className="my-3 text-xs text-[var(--muted)]">Save a copy to keep your changes.</p>
                        {filtered.map(({id,name,description,index,count}) =>
                            <div key={index} className="flex items-center border-b border-border gap-2">
                            <button onClick={async () => {
                                setOpening(name)
                                setError('')
                                try { await onExample(index, active==='Modules') }
                                catch (reason) {
                                    setOpening(null)
                                    setError('Could not open '+name+'. '+String(reason))
                                }
                            }}
                                className="flex-1 min-w-0 flex items-start gap-3 p-3 hover:bg-white/[0.06] text-left">
                                <Cpu size={16} className="mt-0.5 shrink-0 text-cyan"/>
                                <span className="min-w-0 break-words">
                                    <span className="block text-sm text-white">{name} {count>0 && <small className="text-cyan">· {count} {count===1 ? "test" : "tests"}</small>}</span>
                                    <span className="block text-xs leading-5 text-[var(--muted)]">{description}</span>
                                </span>
                            </button>
                            {active==="Modules" && <div className="shrink-0 pr-3"><OpenDocs id={id}/></div>}
                            </div>)}
                        {!filtered.length && <p role="status">No matching {active.toLowerCase()}</p>}
                    </> : <>
                        {projects.map(fp => <button key={fp} title={fp} onClick={async () => {
                            setError('')
                            try {await onOpenRecent(fp)}
                            catch {setError('Could not open '+fp+'. Check the location or use Open Project.')}
                        }} className="w-full flex items-center gap-3 p-3 border-b border-border hover:bg-white/[0.06] text-left">
                            <FolderClosed size={16} className="shrink-0 text-cyan"/>
                            <span className="min-w-0">
                                <span className="block text-sm text-white truncate">{fp.split(/[\\/]/).pop()?.replace(/\.flow$/i,'')}</span>
                                <span className="block text-xs text-[var(--muted)] truncate" dir="rtl"><bdi>{fp}</bdi></span>
                            </span>
                        </button>)}
                        {!projects.length && <p role="status" className="my-4 text-sm text-[var(--muted)]">{recentProjects.length ? 'No matching projects' : 'Open or save a project to see it here.'}</p>}
                    </>}
                </div>
            </section>
          </div>
        </div>
    )
}

type ActionCardProps = {
    icon: React.ReactNode
    label: string
    description: string
    onClick: () => void
    accent: 'cyan' | 'gray'
}

const ActionCard = ({ icon, label, description, onClick, accent }: ActionCardProps) => {
    const accentClasses = accent === 'cyan'
        ? 'border-cyan/20 hover:border-cyan/40 hover:bg-cyan/[0.05] text-cyan'
        : 'border-white/[0.07] hover:border-white/[0.15] hover:bg-white/[0.04] text-gray-400'

    return (
        <button
            onClick={onClick}
            className={`flex flex-col items-center gap-2 p-4 w-[160px] bg-white/[0.02] border rounded transition-all group ${accentClasses}`}
        >
            <div className="opacity-70 group-hover:opacity-100 transition-opacity">{icon}</div>
            <div className="text-center">
                <div className="text-[10px] font-bold text-gray-200 group-hover:text-white transition-colors">{label}</div>
                <div className="text-[8px] text-gray-600 mt-1">{description}</div>
            </div>
        </button>
    )
}

export default WelcomeScreen
