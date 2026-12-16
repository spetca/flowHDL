import {useEffect, useRef, useState} from 'react';
import {validateVcd} from '../../lib/VcdDocument.ts';
import {useTheme} from '../../context/ThemeContext.tsx';
import {readWaveformTiming} from '../../lib/WaveformTiming.ts';

export default function VcdViewer({content}: {content: string}) {
    const frame = useRef<HTMLIFrameElement>(null);
    const {theme} = useTheme();
    const [status, setStatus] = useState('Loading VCD…');
    const [attempt, setAttempt] = useState(0);
    useEffect(() => {
        const onMessage = (event: MessageEvent) => {
            if (event.source !== frame.current?.contentWindow || event.data?.type !== 'flow-vcd-state') return;
            setStatus(event.data.state === 'ready' ? 'VCD loaded · actual HDL event timing' : `Viewer error: ${String(event.data.error)}`);
        };
        window.addEventListener('message', onMessage);
        const timeout = setTimeout(() => setStatus(previous => previous === 'Loading VCD…' ? 'Viewer is taking longer than expected. Close and reopen to retry.' : previous), 20000);
        return () => {window.removeEventListener('message', onMessage); clearTimeout(timeout);};
    }, [attempt]);
    useEffect(() => {
        frame.current?.contentWindow?.postMessage({type: 'flow-surfer-theme', theme}, '*');
    }, [theme]);
    let error = '';
    try {validateVcd(content);} catch (reason) {error = String(reason);}
    const timing = !error ? readWaveformTiming(content) : undefined;
    return <section className="flex h-full flex-col bg-[var(--canvas)] text-[var(--text)]" aria-label="VCD waveform viewer">
        <div className="border-b border-border p-2 text-xs">
            <div className="flex items-center justify-between gap-2"><p role="status">{error || status}</p>
                {!error && (status.startsWith('Viewer error:') || status.includes('longer than expected')) && <button className="rounded border border-border px-2 py-1" onClick={() => {setStatus('Loading VCD…'); setAttempt(value => value + 1);}}>Retry viewer</button>}
            </div>
            <details className="text-[var(--muted)]"><summary>Waveform help · Surfer</summary>
                <p>{timing ? timing.samplePhase === 'pre_edge' ? `${timing.sampleCount} samples before the rising edges, starting at sample 0.` : timing.kind === 'clock' ? `Flow capture: ${timing.sampleCount} post-edge samples. Sample 1 is the first rising edge, not time zero. Clock mapping is embedded in this VCD.` : `Flow capture: ${timing.sampleCount} settled combinational samples; there is no hardware clock.` : 'No Flow timing contract in this file; clock mapping is not assumed.'}</p>
                <p>Local HDL event timing. Expand the hierarchy to add signals; fold groups with their arrows. Select a signal to change its format or move it. You can also drag signals to reorder them.</p>
                <p>Time currently uses the original VCD units; clock-normalized display is still pending. The waveform cursor does not yet move the graph cursor. Exact sampled/scaled values remain available in Inspect captures.</p>
            </details>
        </div>
        {!error && <iframe key={attempt} ref={frame} title="Surfer timing diagram" src="./surfer-viewer/index.html" sandbox="allow-scripts allow-same-origin" className="min-h-0 w-full flex-1 border-0"
            onLoad={() => frame.current?.contentWindow?.postMessage({type: 'flow-vcd-load', content, theme}, '*')} />}
    </section>;
}
