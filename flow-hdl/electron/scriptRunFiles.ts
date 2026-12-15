import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import {RUN_ARTIFACT_LIMIT_MIB} from '../src/lib/SimulationLimits.ts';

/** Write only flat, bounded artifacts into a fresh directory; never overwrite a run. */
export async function saveScriptRunFiles(parent: string, files: Record<string, string>): Promise<string> {
    if (!files || typeof files !== 'object' || Array.isArray(files)) throw Error('Invalid run files');
    const entries = Object.entries(files);
    if (!entries.length || entries.length > 110) throw Error('Invalid run file count');
    let bytes = 0;
    for (const [name, content] of entries) {
        if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,100}$/.test(name) || typeof content !== 'string') throw Error('Invalid run filename/content');
        bytes += Buffer.byteLength(content, 'utf8');
    }
    if (bytes > RUN_ARTIFACT_LIMIT_MIB * 1024 * 1024) throw Error(`Run artifacts exceed ${RUN_ARTIFACT_LIMIT_MIB} MiB`);
    const root = await fs.realpath(parent);
    const directory = await fs.mkdtemp(path.join(root, 'run-'));
    try {
        // Manifest last: a partial write must not appear to be a complete run.
        entries.sort(([a], [b]) => Number(a === 'manifest.json') - Number(b === 'manifest.json'));
        for (const [name, content] of entries) await fs.writeFile(path.join(directory, name), content, {encoding: 'utf8', flag: 'wx'});
    } catch (error) {
        throw Error(`Run save incomplete at ${directory}: ${String(error)}`);
    }
    return directory;
}
