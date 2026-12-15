// Exercise the compiled renderer, Electron preload and local Python backend.
const {app, BrowserWindow, dialog} = require('electron');
const {mkdtempSync} = require('node:fs');
const {tmpdir} = require('node:os');
const {join} = require('node:path');
const {pathToFileURL} = require('node:url');
const {setTimeout: delay} = require('node:timers/promises');

app.setPath('userData', mkdtempSync(join(tmpdir(), 'flow-smoke-')));
delete process.env.VITE_DEV_SERVER_URL;
let passed = false;
app.on('will-quit', event => {
    if (!passed) {
        event.preventDefault();
        app.exit(1);
    }
});
dialog.showErrorBox = (title, message) => console.error(title, message);
setTimeout(() => { console.error('Electron smoke test timed out'); app.quit(); }, 180000).unref();

async function waitFor(label, check) {
    const end = Date.now() + 60000;
    while (Date.now() < end) {
        if (await check()) return;
        await delay(150);
    }
    throw Error('Timed out waiting for ' + label);
}

async function run() {
    await import(pathToFileURL(join(__dirname, 'dist-electron/main.js')).href);
    let page;
    await waitFor('built editor', () => {
        page = BrowserWindow.getAllWindows()[0]?.webContents;
        return page?.getURL().startsWith('file:') && !page.isLoading();
    });
    page.setBackgroundThrottling(false);
    const evaluate = code => page.executeJavaScript(code);
    const until = (label, code) => waitFor(label, () => evaluate(code));
    const click = async selector => {
        const target = 'document.querySelector(' + JSON.stringify(selector) + ')';
        await until(selector, target + ' && !' + target + '.disabled');
        await evaluate(target + '.click()');
    };
    const button = async (label, selector = 'button') => {
        const target = '[...document.querySelectorAll(' + JSON.stringify(selector) +
            ')].find(b => b.textContent.trim().startsWith(' + JSON.stringify(label) + ') && !b.disabled)';
        await until(label, '!!' + target);
        await evaluate(target + '.click()');
    };
    await button('dds_synthesizer', '[role="tabpanel"] button');
    await until('wired DDS graph', "!!document.querySelector('.react-flow__edge-path')");
    await button('Testbench', '[aria-label="Workspace"] button');
    await click('[aria-label="Run Python script"]');
    // A test that produces plots opens its plot tab. Return to the results table.
    await until('Results workspace', `document.querySelector('[aria-label="Workspace"] [aria-current="page"]')?.textContent === 'Results'`);
    await button('Results', '[aria-label="Workspace"] button');
    const status = `document.querySelector('[aria-label="Test results"] tbody tr')?.cells[1].textContent.trim()`;
    await until('DDS result', `['Pass','Fail','Error'].includes(${status})`);
    if (await evaluate(status) !== 'Pass') throw Error('DDS testbench failed');
    const clocks = await evaluate(`document.querySelector('[aria-label="Test results"] tbody tr').cells[3].innerText.trim()`);
    if (clocks !== '2000') throw Error('Unexpected clock count ' + clocks);
    console.log('DDS passed for 2000 clocks');
    if (process.argv.includes('--rtl')) {
        await evaluate(`document.querySelector('[aria-label="Test results"] tbody button[aria-expanded=false]')?.click()`);
        await button('Check RTL');
        await until('Icarus replay', `document.querySelector('[aria-label="RTL comparison"]')?.innerText.includes('RTL matches · 2000 samples · 2 output signals')`);
        console.log('Icarus matched both outputs for 2000 clocks');
    }
    await button('Flowgraph', '[aria-label="Workspace"] button');
    await button('Show HDL');
    await until('linked Verilog', `document.body.innerText.includes('HDL up to date') && !!document.querySelector('[aria-label="Linked HDL"] .rtl-linked')`);
    console.log('Generated Verilog linked to graph');
    passed = true;
}
run().catch(error => console.error(error)).finally(() => app.quit());
