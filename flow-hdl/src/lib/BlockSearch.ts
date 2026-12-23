import type {TLibraryDescriptor} from "../types/TLibraryProps.ts";

export type BlockSearchEntry = TLibraryDescriptor & {category: "Block" | "Module"};

export function searchBlocks(entries: BlockSearchEntry[], query: string): BlockSearchEntry[] {
    const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const normalized = query.trim().toLowerCase();
    const rank = (entry: BlockSearchEntry) => entry.name.toLowerCase() === normalized ? 0
        : entry.name.toLowerCase().startsWith(normalized) ? 1 : 2;
    return entries.filter(entry => {
        const text = `${entry.name} ${entry.source ? '' : entry.id} ${entry.description} ${entry.category}`.toLowerCase();
        return words.every(word => text.includes(word));
    }).sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}

export function snapBlockPosition(position: {x: number; y: number}, grid: number) {
    return {x: Math.round(position.x / grid) * grid, y: Math.round(position.y / grid) * grid};
}
