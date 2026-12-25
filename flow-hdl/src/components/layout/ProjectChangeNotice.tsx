import {useState} from "react";
import {RefreshCw} from "lucide-react";

type Props = {
    path: string;
    missing: boolean;
    busy: boolean;
    reload: () => Promise<void>;
    keepMine: () => Promise<void>;
};

export default function ProjectChangeNotice({path, missing, busy, reload, keepMine}: Props) {
    const [pending, setPending] = useState(false);
    const run = async (action: Props["reload"]) => {
        setPending(true);
        try { await action(); } finally { setPending(false); }
    };
    return <div className="flex shrink-0 flex-wrap items-center gap-3 border-t border-border bg-[var(--surface)] px-4 py-2 text-xs text-[var(--text)]">
        <span role="status" className="flex min-w-0 items-center gap-2">
            <RefreshCw size={14} className="shrink-0 text-cyan"/>
            <span className="truncate" title={path}>{path.split(/[\\/]/).pop()}</span>
            <span className="shrink-0">{missing ? "is missing." : "changed on disk."}</span>
        </span>
        {!missing && <button className="rounded bg-cyan px-3 py-1.5 text-black disabled:opacity-50"
            disabled={busy || pending} onClick={() => run(reload)}>Reload graph</button>}
        <button className="rounded border border-border px-3 py-1.5 disabled:opacity-50"
            disabled={busy || pending} onClick={() => run(keepMine)}>{missing ? "Restore file" : "Keep mine"}</button>
    </div>;
}
