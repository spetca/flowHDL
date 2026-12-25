import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {existsSync, readdirSync, readFileSync, writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {createInterface} from 'node:readline/promises';
import {fileURLToPath} from 'node:url';
import {bootstrapUv} from './bootstrap-uv.mjs';

process.chdir(fileURLToPath(new URL('../', import.meta.url)));
const win = process.platform === 'win32';
const env = 'flow-build/.venv';
const python = env + (win ? '/Scripts/python.exe' : '/bin/python');
const localUv = resolve('flow-build/.uv' + (win ? '.exe' : ''));
const args = new Set(process.argv.slice(2));
const ok = (tool, argv) => spawnSync(tool, argv, {stdio:'ignore'}).status === 0;
function run(tool, argv) {
    const result = spawnSync(tool, argv, {stdio:'inherit'});
    if (result.error) throw result.error;
    if (result.status !== 0) throw Error(tool + ' ' + argv[0] + ' failed.');
}
function npm(...argv) {
    run(process.execPath, [process.env.npm_execpath, ...argv, '--prefix', 'flow-hdl']);
}
function stamp(files) {
    const hash = createHash('sha256').update(process.platform + process.arch);
    for (const path of files) hash.update(readFileSync(path));
    return hash.digest('hex');
}
function current(file, value) {
    return existsSync(file) && readFileSync(file, 'utf8') === value;
}
async function setupPython() {
    const version = ['-c', 'import sys;sys.exit(sys.version_info[:2] != (3,11))'];
    const requirements = ['scripts/requirements-runtime.in','scripts/requirements-cosim.txt'];
    const marker = env + '/.flow-installed';
    const key = stamp(requirements);
    if (existsSync(env) && !ok(python, version)) {
        throw Error('Move the incompatible flow-build/.venv folder aside and retry. Flow needs Python 3.11.');
    }
    const ready = () => ok(python, ['-c','import flask, flask_cors, requests, amaranth, amaranth_yosys, numpy, psutil, scipy, cocotb, cocotb_tools.runner']);
    if (current(marker, key) && ready()) return;
    console.log('Setting up Python 3.11 and cocotb…');
    let uv = existsSync(localUv) ? localUv : ok('uv', ['--version']) ? 'uv' : null;
    if (!existsSync(env) && !uv) {
        const candidates = win ? [['py','-3.11'],['python']] : [['python3.11'],['python3']];
        const found = candidates.find(([tool,...prefix]) => ok(tool,[...prefix,...version]));
        if (found && !ok(found[0],[...found.slice(1),'-m','venv',env]) && !existsSync(python)) {
            throw Error('Could not create the Python environment. Install uv and retry.');
        }
    }
    if (!uv && !ok(python,['-m','pip','--version'])) {
        await bootstrapUv(localUv);
        uv = localUv;
    }
    if (!existsSync(env)) run(uv,['venv','--python','3.11',env]);
    const install = requirements.flatMap(file => ['-r',file]);
    if (uv) run(uv,['pip','install','--python',python,...install]);
    else run(python,['-m','pip','install',...install]);
    if (!ready()) throw Error('The Python environment cannot load the runtime or cocotb.');
    writeFileSync(marker,key);
}
function tools() {
    const probe = spawnSync(python,['flow-build/flowbuild/simulator_tools.py'],{encoding:'utf8'});
    if (probe.status !== 0) throw Error(probe.stderr || 'Could not check installed simulators.');
    return JSON.parse(probe.stdout).missing;
}
function installer() {
    if (win) return ['winget','install','--exact','--id','Icarus.Verilog'];
    if (process.platform === 'darwin') return ['brew','install','icarus-verilog'];
    if (ok('apt-get',['--version'])) return ['sudo','apt-get','install','iverilog'];
    if (ok('dnf',['--version'])) return ['sudo','dnf','install','iverilog'];
    return null;
}
async function setupSimulator() {
    let missing = tools();
    const available = () => Object.keys(missing).filter(name => !missing[name].length);
    if (!available().length || (args.has('--require-icarus') && missing.icarus.length)) {
        const command = installer();
        if (command && process.stdin.isTTY && !process.env.CI && !args.has('--skip-install')) {
            const prompt = createInterface({input:process.stdin,output:process.stdout});
            try {
                const answer = await prompt.question('Install Icarus Verilog with "' + command.join(' ') + '"? [Y/n] ');
                prompt.close();
                if (/^(y|yes|)$/i.test(answer.trim())) {
                    const result = spawnSync(command[0],command.slice(1),{stdio:'inherit'});
                    if (result.error) console.warn(result.error.message);
                    missing = tools();
                }
            } finally { prompt.close(); }
        }
        if (missing.icarus.length) {
            const hint = command ? 'Run ' + command.join(' ') : 'Install Icarus Verilog with your package manager';
            console.warn(hint + ' and restart Flow to enable Icarus replay.');
            if (args.has('--require-icarus')) throw Error('Icarus replay requires ' + missing.icarus.join(', '));
        }
    }
    console.log(available().length ? 'Detected RTL tools: ' + available().join(', ') : 'Model simulation available. RTL replay requires a simulator.');
}
function startDesktop() {
    // Vite's development watcher and production build share dist-electron.
    // Rebuild if either the sources or the last compiled entry points changed.
    const base = 'flow-hdl/';
    const files = readdirSync(base, {withFileTypes:true})
        .filter(entry => entry.isFile() && /[.](ts|js|json|html)$/.test(entry.name))
        .map(entry => base + entry.name);
    for (const folder of ['src','electron','public']) {
        for (const entry of readdirSync(base + folder, {recursive:true, withFileTypes:true})) {
            if (entry.isFile()) files.push(resolve(entry.parentPath, entry.name));
        }
    }
    // The in-app reference imports site/reference.html and site/reference.css.
    for (const entry of readdirSync('site', {withFileTypes:true})) {
        if (entry.isFile() && /[.](html|css)$/.test(entry.name)) files.push(resolve('site', entry.name));
    }
    const source = stamp(files.sort());
    const marker = base + 'node_modules/.flow-desktop';
    const outputs = ['dist/index.html','dist-electron/main.js','dist-electron/preload.js'].map(path=>base+path);
    if (!outputs.every(path=>existsSync(path)) || !current(marker, source + stamp(outputs))) {
        console.log('Building the desktop app. Flow reuses this build until the source changes.');
        npm('run','build');
        writeFileSync(marker, source + stamp(outputs));
    }
    delete process.env.VITE_DEV_SERVER_URL;
    npm('run','electron:preview');
}
async function setupSynthesis() {
    if (win) throw Error('Local synthesis requires macOS or Linux. Export a Vivado run on Windows.');
    const dir = '.tools/synthesis/.venv';
    let uv = existsSync(localUv) ? localUv : ok('uv', ['--version']) ? 'uv' : null;
    if (!uv) {await bootstrapUv(localUv); uv=localUv;}
    if (!existsSync(dir)) run(uv,['venv','--python','3.11',dir]);
    run(uv,['pip','install','--python',dir+'/bin/python',
        'yowasp-yosys==0.68.0.0.post1208','yowasp-nextpnr-ecp5==0.11.1.0.post826']);
    console.log('Restart Flow and open Flowgraph → Synthesis.');
}
async function main() {
    if (+process.versions.node.split('.')[0] < 24) throw Error('Install Node.js 24 and run npm start.');
    if (args.has('--synthesis')) return setupSynthesis();
    await setupPython();
    const marker = 'flow-hdl/node_modules/.flow-installed';
    const key = stamp(['flow-hdl/package-lock.json','flow-hdl/scripts-terminal.cjs']) + process.versions.modules;
    if (!current(marker,key) || !existsSync('flow-hdl/node_modules/electron/path.txt')) {
        npm('ci','--no-audit','--no-fund');
        // Electron now downloads the runtime on first use. Fetch it during setup for offline starts.
        run(process.execPath, ['flow-hdl/node_modules/electron/install.js']);
        writeFileSync(marker,key);
    }
    await setupSimulator();
    if (args.has('--start')) startDesktop();
}
main().catch(error => { console.error(error.message, error.cause?.message ?? ''); process.exitCode = 1; });
