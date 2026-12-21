import OpenDocs from "./OpenDocs.tsx";
import React, { useState } from "react";
import { ChevronRight } from "lucide-react";
import LatexIcon from "../general/LatexIcon.tsx";
import { TLibraryDescriptor } from "../../types/TLibraryProps.ts";
import {getBlockContract} from "../../lib/BlockContracts.ts";

type RightTab = "blocks" | "modules";

type Props = {
    open: boolean
    setOpen: (v: boolean) => void
    blockDescriptors: TLibraryDescriptor[]
    importBlockFromFile: (e: React.ChangeEvent<HTMLInputElement>) => void
    moduleDescriptors: TLibraryDescriptor[]
    importModuleFromFile: (e: React.ChangeEvent<HTMLInputElement>) => void
}

const TabBtn = ({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) => (
    <button onClick={onClick}
        className={`flex-1 py-1.5 text-[9px] font-bold uppercase tracking-widest border-b-2 transition-colors ${
            active ? "text-cyan border-cyan" : "text-gray-600 border-transparent hover:text-gray-400"
        }`}>
        {children}
    </button>
);

const LibraryCard = ({ descriptor, onDragStart }: {
    descriptor: TLibraryDescriptor;
    onDragStart: (event: React.DragEvent, id: string) => void;
}) => {
    const contract = getBlockContract(descriptor.id);
    const latency = contract?.timing.latency;
    const latencyLabel = latency?.kind === "fixed" ? latency.value : latency?.kind;
    return (
        <div
            data-library-card
            className="library-row"
            onDragStart={event => onDragStart(event, descriptor.id)}
            draggable
            title={descriptor.description}
        >
            <div className="library-icon" aria-hidden="true">
                <LatexIcon icon={descriptor.icon} />
            </div>
            <div className="library-copy">
            <span className="library-name">
                {descriptor.name.replaceAll("_", " ")}
            </span>
            {contract && <span className={`text-[10px] uppercase ${
                contract.status === "experimental" ? "text-red-400"
                : contract.status === "verified" ? "text-emerald-400"
                : "text-gray-500"
            }`}>
                <span title={`Support: ${contract.status}. Latency: ${latencyLabel}.`}>
                    {contract.status === 'experimental' ? 'Experimental' : latency?.kind === 'fixed'
                        ? latency.value === 0 ? 'Combinational' : `${latency.value} clock${latency.value === 1 ? '' : 's'}`
                        : 'Configurable latency'}
                </span>
            </span>}
            {descriptor.isCore && <OpenDocs id={descriptor.id}/>}
            </div>
        </div>
    );
};

const LibraryGrid = ({ descriptors, importFromFile }: { descriptors: TLibraryDescriptor[]; importFromFile: (e: React.ChangeEvent<HTMLInputElement>) => void }) => {
    const [search, setSearch] = useState("");

    const onDragStart = (event: React.DragEvent, id: string) => {
        event.dataTransfer.setData("application/json", JSON.stringify({ registryKey: id }));
        event.dataTransfer.effectAllowed = "move";
    };

    const q = search.toLowerCase();
    const filter = (d: TLibraryDescriptor) => !q || d.name.toLowerCase().includes(q) || d.description?.toLowerCase().includes(q);
    const core = descriptors.filter(d => d.isCore && filter(d));
    const adhoc = descriptors.filter(d => !d.isCore && filter(d));

    return (
        <div className="flex flex-col flex-1 min-h-0">
            {/* Search */}
            <div className="px-3 py-2 border-b border-border">
                <input
                    type="text"
                    value={search}
                    onChange={e => setSearch(e.target.value)}
                    aria-label="Search library"
                    placeholder="Search blocks and modules"
                    className="w-full rounded border border-border bg-[var(--canvas)] px-2 py-2 font-mono text-xs text-[var(--text)] placeholder:text-gray-500 focus:border-cyan/50 focus:outline-none"
                />
            </div>
            {/* Import */}
            <div className="px-3 py-1.5 border-b border-border flex items-center justify-end">
                <label className="text-[8px] font-bold uppercase tracking-widest text-gray-600 hover:text-cyan cursor-pointer transition-colors">
                    + Import
                    <input type="file" accept=".json" className="hidden" onChange={importFromFile} />
                </label>
            </div>
            {/* Grid */}
            <div className="flex-1 overflow-y-auto px-2 custom-scrollbar">
                <div className="flex flex-col">
                    {core.map(descriptor => <LibraryCard key={descriptor.id} descriptor={descriptor} onDragStart={onDragStart} />)}
                </div>
                {adhoc.length > 0 && (
                    <>
                        <div className="flex items-center gap-2 my-4">
                            <div className="h-px flex-1 bg-border/50" />
                            <span className="text-[8px] font-bold text-gray-600 uppercase tracking-widest">Custom</span>
                            <div className="h-px flex-1 bg-border/50" />
                        </div>
                        <div className="flex flex-col">
                            {adhoc.map(descriptor => <LibraryCard key={descriptor.id} descriptor={descriptor} onDragStart={onDragStart} />)}
                        </div>
                    </>
                )}
                {core.length === 0 && adhoc.length === 0 && (
                    <div className="flex items-center justify-center mt-8 text-[9px] text-gray-700 uppercase tracking-widest italic">No matches</div>
                )}
            </div>
        </div>
    );
};

const RightPanel = ({ open, setOpen, blockDescriptors, importBlockFromFile, moduleDescriptors, importModuleFromFile }: Props) => {
    const [tab, setTab] = useState<RightTab>("blocks");

    if (!open) {
        return (
            <div className="flex-shrink-0 w-8 flex flex-col items-center pt-2 bg-[var(--surface)] border-l border-border">
                <button
                    onClick={() => setOpen(true)}
                    title="Open block library"
                    className="p-1.5 text-gray-600 hover:text-gray-300 transition-colors"
                >
                    <ChevronRight className="w-3.5 h-3.5" />
                </button>
            </div>
        );
    }

    return (
        <div className="block-library flex-shrink-0 flex flex-col bg-[var(--surface)] border-l border-border" style={{ width: 238 }}>
            {/* Tab bar + collapse */}
            <div className="flex items-center flex-shrink-0 border-b border-border bg-black/20">
                <div className="flex flex-1">
                    <TabBtn active={tab === "blocks"} onClick={() => setTab("blocks")}>Blocks</TabBtn>
                    <TabBtn active={tab === "modules"} onClick={() => setTab("modules")}>Modules</TabBtn>
                </div>
                <button
                    onClick={() => setOpen(false)}
                    className="px-2 text-gray-700 hover:text-gray-400 transition-colors flex-shrink-0"
                    title="Collapse"
                >
                    <ChevronRight className="w-3 h-3" />
                </button>
            </div>

            {/* Content */}
            <div className="flex-1 min-h-0 flex flex-col">
                {tab === "blocks" && (
                    <LibraryGrid descriptors={blockDescriptors} importFromFile={importBlockFromFile} />
                )}
                {tab === "modules" && (
                    <LibraryGrid descriptors={moduleDescriptors} importFromFile={importModuleFromFile} />
                )}
            </div>
        </div>
    );
};

export default RightPanel;
