import {parseScriptCaptures, type ScriptCapture} from './ScriptCapture.ts';
import {parsePlotDocument} from './NativePlots.ts';
import {validateVcd} from './VcdDocument.ts';
import {parseSweep,type SweepResult} from './Sweep.ts';
import type {TPlot} from '../types/TPlot.ts';

export type RunManifest = {format: 'flow-script-run'; formatVersion: 1; files: string[];
    meta?: import('./TestMeta.ts').TestMeta; createdAt?: string; outcome?: string; test?: {id: string; name: string}};
export function parseRunManifest(text: string): RunManifest {
    const value = JSON.parse(text);
    if (value?.format !== 'flow-script-run' || value.formatVersion !== 1 || !Array.isArray(value.files)
        || !value.files.includes('results.json') || value.files.length > 110 || new Set(value.files).size !== value.files.length
        || value.files.some((name: unknown) => typeof name !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,100}$/.test(name) || name === 'manifest.json')) throw Error('Invalid or unsupported saved-run manifest.');
    if (value.createdAt !== undefined && (typeof value.createdAt !== 'string' || !Number.isFinite(Date.parse(value.createdAt)))) throw Error('Invalid run date.');
    if (value.outcome !== undefined && !['completed', 'assertion', 'execution'].includes(value.outcome)) throw Error('Invalid run outcome.');
    if (value.test !== undefined && (typeof value.test?.id !== 'string' || typeof value.test?.name !== 'string' || value.test.name.length > 200)) throw Error('Invalid run test identity.');
    return value;
}

export type SavedRun = {testId?:string; name: string; date?: string; outcome: string; failed?: boolean; script?: string; console: string; error?: string;
    sweep?: SweepResult; captures: ScriptCapture[]; plots: TPlot[]; waveforms: Array<{name: string; content: string}>};
export function parseSavedRun(files: Record<string, string>): SavedRun {
    const manifest = parseRunManifest(files['manifest.json']);
    for (const name of manifest.files) if (typeof files[name] !== 'string') throw Error(`Missing saved-run artifact: ${name}`);
    const result = JSON.parse(files['results.json']);
    if (!result || typeof result !== 'object' || Array.isArray(result)) throw Error('Invalid saved results.');
    let captures = result.captures ?? [];
    // Headless Run.save exports one experiment response rather than a GUI script envelope.
    if (result.experimentFormatVersion === 1) {
        if (!files['design.ir.json']) throw Error('Headless run is missing its design snapshot.');
        captures = [{...result, id: 'run-1', module: JSON.parse(files['design.ir.json'])}];
    }
    const optionalText = (value: unknown) => typeof value === 'string' ? value : undefined;
    return {testId:manifest.test?.id, name: manifest.test?.name ?? 'Saved run', date: manifest.createdAt,
        failed: manifest.outcome==='assertion' || manifest.outcome==='execution',
        outcome: manifest.outcome === 'completed' ? 'Recorded completion' : manifest.outcome === 'assertion' ? 'Recorded assertion failure'
            : manifest.outcome === 'execution' ? 'Recorded execution error' : 'Hardware capture · checks unknown',
        script: files['sim.py'], console: files['console.txt'] ?? optionalText(result.console) ?? '', error: optionalText(result.error),
        sweep: parseSweep(result.sweep), captures: parseScriptCaptures(captures), plots: files['plots.flowplot'] ? parsePlotDocument(files['plots.flowplot']) : [],
        waveforms: manifest.files.filter(name => name.toLowerCase().endsWith('.vcd')).map(name => ({name, content: validateVcd(files[name])})),
    };
}
