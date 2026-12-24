// Exercise startup decisions without mounting an AppImage or changing host policy.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {linuxOptions} from './linux.mjs';

async function launcher(t, probe) {
    const dir = mkdtempSync(join(tmpdir(), 'FlowHDL test '));
    t.after(() => rmSync(dir, {recursive:true, force:true}));
    const entry = join(dir, 'AppRun');
    const options = linuxOptions('AppImage');
    assert.deepEqual(options.appImage.executableArgs, []);
    await options.afterPack({appOutDir:dir});
    function command(name, body) {
        writeFileSync(join(dir, name), '#!/bin/sh\n' + body + '\n', {mode:0o755});
    }
    command('id', 'echo 1000');
    command('flowhdl', 'printf "%s\\n" "$@"');
    if (probe !== undefined) command('unshare', 'exit ' + probe);
    return (...args) => spawnSync(entry, args, {encoding:'utf8', env:{APPDIR:dir, PATH:dir}});
}

test('Linux defaults to deb and rejects unknown targets', () => {
    assert.equal(linuxOptions().linux.target, 'deb');
    assert.throws(() => linuxOptions('rpm'), /FLOW_LINUX_TARGET/);
});

test('AppImage forwards the original arguments when user namespaces work', async t => {
    const result = (await launcher(t, 0))('--user-data-dir=/tmp/space here', 'project.flow');
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, '--user-data-dir=/tmp/space here\nproject.flow\n');
});

test('AppImage stops before launching Electron when the probe fails or is missing', async t => {
    for (const code of [1, undefined]) {
        const result = (await launcher(t, code))('project.flow');
        assert.equal(result.status, 1);
        assert.equal(result.stdout, '');
        assert.match(result.stderr, /user namespaces.*\.deb/);
    }
});

test('AppImage refuses a sandbox override', async t => {
    const run = await launcher(t, 0);
    for (const arg of ['--no-sandbox', '--no-sandbox=true', '--disable-namespace-sandbox']) {
        const result = run('project.flow', arg);
        assert.equal(result.status, 1);
        assert.equal(result.stdout, '');
        assert.match(result.stderr, /requires the Chromium sandbox/);
    }
});
