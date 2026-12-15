import type {ScriptCapture} from '../../lib/ScriptCapture.ts';

export default function CaptureTimeline({capture,index,move}: {
    capture:ScriptCapture; index:number; move:(index:number)=>void
}) {
    const start = capture.sequential ? 1 : 0;
    const end = start + capture.clocks - 1;
    return <div className="flex min-w-52 flex-1 items-center gap-2 text-xs">
        <span className="whitespace-nowrap font-mono">{capture.sequential ? 'Clock' : 'Sample'} {start+index} / {end}</span>
        <input type="range" className="min-w-16 flex-1 accent-[var(--cyan)]" aria-label="Recorded position"
            min={start} max={end} value={index+start} disabled={capture.clocks===1}
            onChange={event=>move(Number(event.target.value)-start)} onKeyDown={event=>event.stopPropagation()} />
    </div>;
}
