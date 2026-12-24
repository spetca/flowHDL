import type {TParam} from "../types/TBlockProps.ts";

export function parameterSummary(params: TParam[]): {label: string; full: string}[] {
    return params.map(param => {
        const value = param.parameter ? `${param.parameter} (${param.value})` : String(param.value);
        const full = `${param.name || param.id}: ${value}`;
        return {full, label: value.length > 32 ? `${param.name || param.id}: ${value.slice(0,29)}…` : full};
    });
}

export const snapSize = (value: number, minimum: number) => Math.max(minimum, Math.ceil(value / 10) * 10);

/** Boundary terminals have one text column, not two opposing port columns. */
export function fitBoundaryNodeSize(name: string) {
    return {width: snapSize(Math.min(320, name.length * 7 + 32), 60), height: 40};
}

export function fitNodeSize(baseWidth: number, portHeight: number, baseHeight: number, labels: string[], types: string[], parameterCount: number) {
    // Conservative text estimates; user resizing handles unusually long labels.
    const column = Math.max(0, ...labels.map(text => text.length * 7), ...types.map(text => text.length * 5.5));
    return {width: snapSize(Math.min(480, column * 2 + 40), baseWidth),
        height: snapSize(Math.max(portHeight, baseHeight) + parameterCount * 14 + (parameterCount ? 12 : 0), 40)};
}

// A terminal takes 40px plus its 30px caption and 50px of inter-node spacing.
export const terminalRow = {'--flow-port-pitch': 120}

export function portRows(count: number, labeled: boolean, style: unknown) {
    const first = labeled ? 50 : 20
    const pitch = (style as Partial<typeof terminalRow> | undefined)?.['--flow-port-pitch'] === 120
        ? 120 : labeled ? 40 : 20
    const y = (index: number) => first + index * pitch
    return {y, height: count ? y(count - 1) + 20 : labeled ? 30 : 20}
}
