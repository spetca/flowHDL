import {accessSync, constants, statSync} from 'node:fs';
import {isAbsolute} from 'node:path';

/** Validate a user-selected executable without running it or interpreting shell text. */
export function validateSynthesisPath(value: unknown): string {
    if (typeof value !== 'string') throw Error('Synthesis path must be text');
    const executable = value.trim();
    if (!executable) return ''; // Clear override: use backend discovery.
    if (!isAbsolute(executable)) throw Error('Choose an absolute executable path, not a command');
    if (!statSync(executable).isFile()) throw Error('Choose an executable file, not a folder');
    accessSync(executable, constants.X_OK);
    return executable;
}
