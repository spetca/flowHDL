import {useEffect,useRef,useState} from 'react';
import {Terminal} from '@xterm/xterm';
import {FitAddon} from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import {Clipboard,Paperclip,Trash2} from 'lucide-react';
import {analysisPrompt,type terminalSignals} from '../../lib/TerminalSignals.ts';
import type {TerminalInfo} from '../../types/Terminal.ts';
import {useTheme} from '../../context/ThemeContext.tsx';

export default function TerminalPanel({project,signals,visible,close}:{
    project:string|null; signals:ReturnType<typeof terminalSignals>;visible:boolean;close:()=>void;
}) {
    const bridge=window.electronAPI!.terminal!;
    const host=useRef<HTMLDivElement>(null);
    const session=useRef<{term:Terminal;id:string}>();
    const [info,setInfo]=useState<TerminalInfo>();
    const [exit,setExit]=useState('');
    const [snapshot,setSnapshot]=useState<Pick<NonNullable<typeof signals>,'label'|'cursor'>>();
    const source=useRef<WeakRef<object>>();
    const changed=snapshot && (source.current?.deref()!==signals?.source || signals?.cursor!==snapshot.cursor);
    const [message,notify]=useState('');
    const [restart,reset]=useState(0);
    const {theme}=useTheme();
    useEffect(()=>{
        const element=host.current!;
        const term=new Terminal({fontSize:13,fontFamily:'Menlo, Consolas, monospace',cursorBlink:true,
            scrollback:5000,allowProposedApi:false,screenReaderMode:true});
        const fit=new FitAddon();
        const id=crypto.randomUUID();
        session.current={term,id};
        term.loadAddon(fit);
        term.open(element);
        fit.fit();
        let disposed=false;
        setExit('');setInfo(undefined);setSnapshot(undefined);notify('');
        const ended=(reason:string)=>{
            if (disposed) return;
            term.options.disableStdin=true;
            setExit(reason);
            setInfo(undefined);
        };
        const unsubscribe=bridge.subscribe(packet=>{
            if (packet.id!==id) return;
            if ('data' in packet) term.write(packet.data,()=>{if(!disposed)bridge.ack(id,packet.data.length);});
            else ended('Shell exited ('+packet.exit+')');
        });
        term.onData(data=>bridge.write(id,data));
        term.onResize(({cols,rows})=>bridge.resize(id,cols,rows));
        const observer=new ResizeObserver(()=>{if(element.clientWidth && element.clientHeight)fit.fit();});
        observer.observe(element);
        // Let a StrictMode probe mount finish before starting a shell.
        queueMicrotask(()=>{
            if(disposed) return;
            bridge.start(id,project,term.cols,term.rows).then(details=>{
                if (!disposed) {setInfo(details);if(element.clientHeight)term.focus();}
            }).catch(error=>ended(String(error)));
        });
        return ()=>{
            disposed=true;
            unsubscribe();observer.disconnect();bridge.close(id);term.dispose();session.current=undefined;
        };
    },[bridge,project,restart]);
    useEffect(()=>{
        const term=session.current?.term;
        if (!term) return;
        const css=getComputedStyle(host.current!);
        term.options.theme={background:css.getPropertyValue('--canvas').trim(),foreground:css.getPropertyValue('--text').trim(),
            cursor:css.getPropertyValue('--accent').trim(),selectionBackground:'#4286d766'};
        if (visible) term.focus();
    },[theme,visible,restart]);
    const attach=async()=>{
        if(!signals || !session.current) return;
        const {id,term}=session.current;
        try {
            await bridge.attach(id,signals.serialize());
            if (session.current?.id!==id) return;
            source.current=new WeakRef(signals.source);setSnapshot({label:signals.label,cursor:signals.cursor});notify('');term.focus();
        } catch(error){notify(String(error));}
    };
    const copy=async()=>{
        try {await navigator.clipboard.writeText(analysisPrompt);notify('Prompt copied. Paste it into your agent.');}
        catch {notify('Clipboard unavailable. Ask your agent to inspect FLOW_SIGNALS.');}
        session.current?.term.focus();
    };
    return <div className="flex h-full min-h-0 flex-col bg-[var(--canvas)]">
        <div className="flex shrink-0 items-center gap-3 border-b border-border px-3 py-1.5 text-xs text-[var(--muted)]">
            {exit ? <><span role="status" className="truncate" title={exit}>{exit}</span>
                <button className="shrink-0 text-cyan" onClick={()=>reset(n=>n+1)}>Restart shell</button></> : <>
            <span className="min-w-0 truncate" title={info?.cwd}>{info ? (project ? info.cwd.split(/[\\/]/).pop() : 'Temporary workspace') : 'Starting shell…'}</span>
            <button className="flex shrink-0 items-center gap-1 text-cyan disabled:opacity-50" disabled={!info || !signals}
                title={signals?'Write '+signals.label+' to a local JSON snapshot':'Open a signal capture, waveform or plot, or step a vector first.'}
                onClick={attach}><Paperclip size={13}/>{snapshot?'Refresh snapshot':'Attach signals'}</button>
            {snapshot ? <>
                <span role="status" className="truncate" title={info?.signals}>FLOW_SIGNALS · {snapshot.label}</span>
                {changed && <span className="shrink-0 text-amber-500">View changed</span>}
                <button className="flex shrink-0 items-center gap-1 text-cyan" title={analysisPrompt} onClick={copy}><Clipboard size={13}/>Copy agent prompt</button>
            </> : <span className="truncate">{signals ? signals.label : 'Open signals or plots to attach data'}</span>}
            </>}
            <button className="ml-auto shrink-0 hover:text-red-400" aria-label="End terminal" title="End terminal" onClick={close}><Trash2 size={15}/></button>
        </div>
        {message && <p role="status" className="px-3 py-1 text-xs">{message}</p>}
        <div className="min-h-0 flex-1 py-1 pl-3 pr-1" onKeyDown={e=>e.stopPropagation()}>
            <div ref={host} className="h-full" aria-label="Project terminal"/>
        </div>
    </div>;
}
