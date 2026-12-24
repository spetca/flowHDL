import {hardwareModule} from '../../lib/HardwareGraph.ts';
import {useRef, useState} from "react";
import {API_BASE} from "../../lib/ApiBase.ts";
import {getFlowGraphJson} from "../../lib/ModuleGeneration.ts";
import type {TGraphProps} from "../../types/TGraphProps.ts";

const profiles = {
    difi_subsystem: "TX + RX with AXI4-Lite control",
    difi_duplex_axis: "TX + RX streams",
    difi_tx_axis: "TX stream",
    difi_rx_axis: "RX stream",
};

export default function AxiExport({nodes, edges, moduleName, levelParams}: Pick<TGraphProps, "nodes" | "edges" | "moduleName" | "levelParams">) {
    const dialog = useRef<HTMLDialogElement>(null);
    const [profile, choose] = useState("difi_subsystem");
    const [width, setWidth] = useState(32);
    const [dual, setDual] = useState(false);
    const [cdc, setCdc] = useState(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    async function download() {
        setBusy(true);
        setError("");
        try {
            const response = await fetch(API_BASE + "/api/generate-hdl/", {
                method: "POST", headers: {"Content-Type": "application/json"},
                body: JSON.stringify({module: hardwareModule(getFlowGraphJson(moduleName, nodes, edges, levelParams)), axi: {profile, width, cdc, lanes: dual ? 2 : 1}}),
            });
            if (!response.ok || !response.headers.get("content-type")?.includes("application/zip")) {
                const detail = await response.json().catch(() => null);
                throw Error(detail?.error || "Restart Flow with the updated AXI exporter.");
            }
            const link = document.createElement("a");
            link.href = URL.createObjectURL(await response.blob());
            link.download = profile + ".zip";
            link.click();
            setTimeout(() => URL.revokeObjectURL(link.href), 60000);
            dialog.current?.close();
        } catch (e) {
            setError(String(e));
        } finally {
            setBusy(false);
        }
    }
    return <>
        <button className="text-cyan hover:underline" onClick={() => dialog.current?.showModal()}>Export AXI</button>
        <dialog ref={dialog} aria-label="DIFI AXI export" className="m-auto w-[440px] max-w-full whitespace-normal rounded border border-border bg-panel p-6 text-inherit backdrop:bg-black/60"
            onCancel={e => { if (busy) e.preventDefault(); }}>
            <h2 className="mb-4 text-base">Export DIFI hardware</h2>
            <fieldset disabled={busy} className="flex flex-col gap-4">
                <label>Interface
                    <select className="mt-1 block w-full bg-panel p-2" value={profile} onChange={e => choose(e.target.value)}>
                        {Object.entries(profiles).map(([id, title]) => <option key={id} value={id}>{title}</option>)}
                    </select>
                </label>
                <label><input type="checkbox" aria-label="Two I/Q lanes" checked={dual} onChange={e => {
                    setDual(e.target.checked);
                    if (e.target.checked) setWidth(64);
                }}/> Two I/Q lanes (16 bits each for I and Q)</label>
                <label>Packet stream width
                    <select className="mt-1 block w-full bg-panel p-2" disabled={dual} value={width} onChange={e => setWidth(Number(e.target.value))}>
                        {[32, 64, 128].map(n => <option key={n} value={n}>{n} bits</option>)}
                    </select>
                </label>
                <label><input type="checkbox" checked={cdc} onChange={e => setCdc(e.target.checked)}/> Separate packet clock (async FIFOs)</label>
                <p>All sources must honor TREADY. {dual
                    ? "The first pair occupies the low 32 bits. Use TKEEP to mark a single final pair. Narrow RX formats use one lane."
                    : "Wider beats are processed one 32-bit word at a time."}</p>
                {profile !== "difi_rx_axis" && <p>TX buffers up to 1,024 signed 16-bit I/Q pairs per frame. End each frame with TLAST.</p>}
                {error && <p role="alert" className="text-red-400">{error}</p>}
                <div className="flex justify-end gap-5">
                    <button onClick={() => dialog.current?.close()}>Cancel</button>
                    <button className="text-cyan" onClick={download}>{busy ? "Generating…" : "Download ZIP"}</button>
                </div>
            </fieldset>
        </dialog>
    </>;
}
