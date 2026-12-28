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
        setImmediate(()=>app.exit(1));
    }
});
dialog.showErrorBox = (title, message) => console.error(title, message);
function finish() {
    // The test profile and any modified examples belong only to this invocation.
    dialog.showMessageBox = async () => ({response:1});
    dialog.showMessageBoxSync = () => 1;
    app.quit();
}
setTimeout(() => { console.error('Electron smoke test timed out'); finish(); }, process.argv.includes('--wires') ? 900000 : 180000).unref();

async function waitFor(label, check, limit) {
    const end = Date.now() + (limit ?? (process.argv.includes('--timing') ? 120000 : 60000));
    while (Date.now() < end) {
        if (await check()) return;
        await delay(process.argv.includes('--wires') ? 40 : 150);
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
    const base = await evaluate('window.electronAPI?.getApiBase()');
    if (!base || !await evaluate("window.electronAPI.sandboxed")) throw Error('Sandboxed preload unavailable');
    if ((await fetch(base+'/health/')).status !== 401) throw Error('Backend accepted anonymous request');
    if (!await evaluate("fetch(window.electronAPI.getApiBase()+'/health/').then(r=>r.ok)")) throw Error('Editor authentication failed');
    if (await evaluate("window.electronAPI.readFile("+JSON.stringify(__filename)+").then(()=>true,()=>false)"))
        throw Error('File read outside selection');
    const until = (label, code, limit) => waitFor(label, () => evaluate(code), limit);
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

    if (process.argv.includes('--libraries')) {
        const {readFileSync, writeFileSync, mkdirSync} = require('node:fs');
        const root = mkdtempSync(join(tmpdir(),'flow-modules-'));
        const parent = join(root,'receiver','receiver.flow');
        const folders = ['radios','filters'].map(name => join(root,name));
        const file = join(folders[0],'dsp','translator.flow');
        for (const folder of [join(root,'receiver'),join(folders[0],'dsp'),folders[1]]) mkdirSync(folder,{recursive:true});
        const text = readFileSync(join(__dirname,'../site/media/frequency_translator.flow'),'utf8');
        writeFileSync(file,text);
        writeFileSync(join(folders[1],'other.flow'),text);
        writeFileSync(parent,JSON.stringify({...JSON.parse(text),name:'receiver',graph:{nodes:[],edges:[]},tests:[]}));
        dialog.showOpenDialog = async (_, options) => ({canceled:false,filePaths:
            options.properties.includes('multiSelections') ? folders : [options.defaultPath || parent]});
        const open = async () => {
            await button('Open Project');
            await button('Modules','.block-library button');
        };
        const count = "document.querySelectorAll('.custom-module').length";
        const displayed = "document.querySelectorAll('.react-flow__node').length";
        const saved = () => JSON.parse(readFileSync(parent,'utf8'));
        await open();
        await button('Add folder');
        await until('two same-named modules',count+'===2');
        if (await evaluate(`window.electronAPI.readFile(${JSON.stringify(file)}).then(()=>true,()=>false)`))
            throw Error('Library discovery granted general filesystem access');
        if (await evaluate(`window.electronAPI.setPreferences({moduleFolders:[]}).then(()=>true,()=>false)`))
            throw Error('Generic preferences permitted arbitrary library roots');
        await page.reload();
        await open();
        await until('persisted folders',count+'===2');
        await evaluate(`(() => {
            const input = document.querySelector('.block-library input[type="file"]');
            if (!input.accept.includes('.flow')) throw Error('Project extension missing');
            const data = new DataTransfer();
            data.items.add(new File([JSON.stringify({id:'module',name:'user_file',graph:{nodes:[],edges:[]}})], 'user_file.flow'));
            input.files = data.files;
            input.dispatchEvent(new Event('change', {bubbles:true}));
        })()`);
        await until('direct .flow import',`document.querySelector('.block-library').textContent.includes('user file')`);
        await evaluate(`(() => {
            const dt = new DataTransfer();
            const card = document.querySelector('.custom-module');
            card.dispatchEvent(new DragEvent('dragstart',{bubbles:true,dataTransfer:dt}));
            document.querySelector('.react-flow__pane').dispatchEvent(new DragEvent('drop',{
                bubbles:true,clientX:620,clientY:350,dataTransfer:dt}));
        })()`);
        await until('dragged module',displayed+'===1');
        await waitFor('saved snapshot',()=>saved().graph.nodes.length===1);
        const design = saved(), instance = design.graph.nodes[0].data;
        if (instance.inputPorts.length!==3 || instance.outputPorts.length!==2 ||
            instance.libraryLink?.state!=='linked' || !instance.graph?.nodes.length ||
            instance.tests || design.tests.length || JSON.stringify(design).includes('translator.flow'))
            throw Error('Module boundary, test isolation or snapshot failed');
        await click('.module-folder .remove-folder');
        await until('one folder left',count+'===1');
        if(readFileSync(file,'utf8')!==text) throw Error('Source changed');
        await page.reload();
        await open();
        await until('snapshot survives folder removal',displayed+'===1 && '+count+'===1');
        const extra = join(folders[1],'new.flow');
        writeFileSync(extra,JSON.stringify({...JSON.parse(text),name:'translation_stage'}));
        await click('[aria-label="Refresh module folders"]');
        await until('new project discovered',count+'===2');
        await evaluate(`document.querySelector('.react-flow__pane').dispatchEvent(
            new MouseEvent('dblclick',{bubbles:true,clientX:550,clientY:370}))`);
        await until('canvas search',`!!document.querySelector('[aria-label="Find blocks"]')`);
        await evaluate(`(() => {
            const input = document.querySelector('[aria-label="Find blocks"]');
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'translation_stage');
            input.dispatchEvent(new Event('input',{bubbles:true}));
        })()`);
        await until('one custom search result',`document.querySelectorAll('[role="option"]').length===1`);
        await click('[role="option"]');
        await until('canvas insert',displayed+'===2');
        await waitFor('new saved instance',()=>saved().graph.nodes.some(n=>n.data.name==='translation_stage'));
        await click('[aria-label="Open source project other.flow"]');
        await until('source project mounted',`!!document.querySelector('.react-flow__node[data-id="mixer"]')`);
        await button('Results','[aria-label="Workspace"] button');
        await until('source testbenches available',`document.querySelectorAll('[aria-label="Test results"] tbody').length===1`);
        console.log('Library scan, restart, drag, standalone tests, refresh and snapshot persistence passed');
        return;
    }

    if (process.argv.includes('--wires')) {
        BrowserWindow.fromWebContents(page).hide();
        const directory = process.argv[process.argv.indexOf('--wires') + 1];
        return require('./check-wires.cjs')(directory, {dialog, button, click, evaluate, until});
    }
    if (process.argv.includes('--rename')) {
        const {readFileSync, writeFileSync} = require('node:fs');
        const file = join(mkdtempSync(join(tmpdir(), 'flow-rename-')), 'frequency_translator.flow');
        const project = JSON.parse(readFileSync(join(__dirname, '../site/media/frequency_translator.flow'), 'utf8'));
        delete project.graph.nodes.find(node => node.id === 'nco').data.libraryLink;
        writeFileSync(file, JSON.stringify(project));
        dialog.showOpenDialog = async () => ({canceled:false, filePaths:[file]});
        await button('Open Project');
        const node = `document.querySelector('.react-flow__node[data-id="nco"] .flow-block')`;
        const current = `document.querySelector('[aria-label="Hierarchy breadcrumb"] [aria-current="page"]')`;
        const enterModule = async name => {
            await until('oscillator', '!!' + node);
            await evaluate(node + ".dispatchEvent(new MouseEvent('dblclick',{bubbles:true}))");
            await until(name, current + '?.innerText === ' + JSON.stringify(name));
        };
        await enterModule('nco');
        await click('[aria-label="Hierarchy breadcrumb"] [aria-current="page"]');
        const field = `document.querySelector('[aria-label="Verilog module name"]')`;
        await until('name editor', '!!' + field);
        for (const name of ['mixer', 'oscillator']) {
            await evaluate(`(() => {
                const input = ${field};
                Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, '${name}');
                input.dispatchEvent(new Event('input', {bubbles:true}));
            })()`);
            await until('name validation', field + `.getAttribute('aria-invalid') === '${name === 'mixer'}'`);
            await evaluate(field + ".dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}))");
        }
        await until('new breadcrumb', current + "?.innerText === 'oscillator'");
        await click('[aria-label="Hierarchy breadcrumb"] button:first-child');
        await enterModule('oscillator');
        return;
    }
    if (process.argv.includes('--suite')) {
        const {readFileSync,writeFileSync} = require('node:fs');
        let trusted = false, prompts = 0;
        // Reload only the disposable suite project, even if the test window received a click.
        dialog.showMessageBoxSync = (_, options) => {
            if(options.message!=='Discard unsaved changes?') throw Error('Unexpected reload confirmation');
            return 1;
        };
        dialog.showMessageBox = async (_, options) => {
            if (!options.message.startsWith('Run Python testbenches')) throw Error('Unexpected confirmation');
            prompts++;
            return {response: Number(trusted)};
        };
        const folder=mkdtempSync(join(tmpdir(),'flow-suite-'));
        const file=join(folder,'frequency_translator.flow');
        // The sweep of 36 cases, two single tests and one that runs until it is stopped.
        const project=JSON.parse(readFileSync(join(__dirname,'../site/media/frequency_translator.flow'),'utf8'));
        const library=JSON.parse(readFileSync(join(__dirname,'public/coreModules/frequency_translator.json'),'utf8')).tests;
        const single=['phase_sweep','upconversion'].map(id=>library.find(t=>t.id===id));
        project.tests=[...single,...project.tests];
        const save=()=>writeFileSync(file,JSON.stringify(project));
        save();
        dialog.showOpenDialog=async()=>({canceled:false,filePaths:[file]});
        const results='document.querySelector(\'[aria-label="Test results"]\')';
        const open=async(count=3)=>{
            await button('Open Project');
            await button('Results','[aria-label="Workspace"] button');
            await until('all tests',results+`.querySelectorAll('tbody button[aria-expanded]').length===${count}`);
        };
        const home=async()=>{await page.reload();await until('home',`document.body.innerText.includes('Open Project')`);};
        const expand=name=>evaluate(`[...document.querySelectorAll('tbody button[aria-expanded=false]')].find(b=>b.textContent.includes(${JSON.stringify(name)})).click()`);
        await open();
        const matches=`[...document.querySelectorAll('[aria-label="RTL comparison"]')].filter(td=>td.innerText.includes('Matched · Current')).length`;
        const done=`![...${results}.querySelectorAll('button')].some(b=>b.innerText.startsWith('Stop'))`;
        const cases=results+".innerText.includes('36 of 36 cases')";
        await button('Run all with co-simulation');
        await waitFor('trust decision',()=>prompts===1);
        await until('cancelled suite', done);
        if (await evaluate(matches) !== 0) throw Error('Cancelled suite produced results');
        trusted = true;
        await button('Run all with co-simulation');
        await until('usage line',`/of \\d+ workers/.test(document.querySelector('[aria-label="Compute use"]')?.innerText)`);
        await until('suite replay',matches+'===3 && '+done+' && '+cases,120000);
        if(prompts!==2) throw Error('Expected one confirmation per suite');
        console.log('Two tests and 36 sweep cases passed and matched in Icarus');
        const summary=JSON.parse(readFileSync(join(folder,'sim/meta.json'),'utf8'));
        for (const test of summary.tests) {
            const entries=require('node:fs').readdirSync(join(folder,'sim',test.folder)).sort();
            if (entries.join(',')!==[test.folder+'.py','results'].sort().join(',')) throw Error('Unexpected test folder '+entries);
            readFileSync(join(folder,'sim',test.folder,'results','manifest.json'),'utf8');
        }
        if(summary.tests.length!==3 || !summary.tests.every(t=>t.status==='pass' && t.cosim?.status==='match')
            || summary.tests.find(t=>t.id==='translate').cases.passed!==36) throw Error('Incorrect saved suite results');
        await button('Run all');
        await until('model rerun started','!('+done+')');
        await until('unchanged captures',matches+'===3 && '+done);
        await home();
        await open();
        await until('saved RTL results',matches+'===3 && '+cases);
        await expand('upconversion');
        await until('saved plot and signal shortcuts', `['Plots','Signals','Waveform'].every(label=>
            [...document.querySelectorAll('tbody button')].some(b=>b.innerText.startsWith(label)))`);
        await button('Plots','tbody button');
        await until('saved plot', `!!document.querySelector('svg[aria-label^="Upconverted"]')`);
        console.log('Reopened saved plots directly from the summary');

        await button('Summary');
        await expand('translate');
        const table='document.querySelector(\'[aria-label="Cases"]\')';
        await until('saved cases',table+"?.querySelectorAll('tr[data-case]').length===36");
        await evaluate(`{const input=document.querySelector('[aria-label="Filter cases"]');
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'shift_hz=62500 initial_phase_deg=90 seed=1');
            input.dispatchEvent(new Event('input',{bubbles:true}));}`);
        await until('one filtered case',table+"?.querySelectorAll('tr[data-case]').length===1");
        await button('Open','tr[data-case] button');
        await until('signals of the case',`!!document.querySelector('[aria-label="Exact script waveforms"]') &&
            [...document.querySelectorAll('[data-center-tab]')].some(tab=>tab.innerText.includes('shift_hz=62500, initial_phase_deg=90, seed=1 · captures'))`);
        await until('plots and waveform of the case',`['plots','run-1.vcd'].every(name=>
            [...document.querySelectorAll('[data-center-tab]')].some(tab=>tab.innerText.includes('seed=1 · '+name)))`);
        await button('Summary');
        await until('cases again',table+'!==null');
        await button('Plot cases');
        await until('plot of the cases',`!!document.querySelector('svg[aria-label*="peak_hz by shift_hz"]')`);
        console.log('Filtered the cases, opened one with its signals and plotted all of them');

        await home();
        project.tests[2].script+='\n# Changed test\n';
        project.tests.push({id:'endless',name:'endless',script:'# flow:script-v1\nwhile True: pass\n'});
        // Its case ends at once in the sweep. While this file exists, opening the case takes forever.
        const hold=join(folder,'hold');
        project.tests.push({id:'waiting',name:'waiting',script:`# flow:script-v1\nimport pathlib\np = sweep(n=[1])\nwhile pathlib.Path(${JSON.stringify(hold)}).exists(): pass\n`});
        save();
        await open(5);
        await until('one stale result',matches+`===2 && ${results}.innerText.includes("Out of date")`);
        console.log('Retained matches on rerun and reopen, invalidated the changed test');
        await button('Run all');
        await until('others finish beside an endless test',results+".innerText.includes('4 of 5 tests finished')");
        await button('Stop');
        await until('stopped',done+' && '+results+".innerText.includes('Stopped')");
        const idle=async()=>{
            const usage=await evaluate(`fetch(window.electronAPI.getApiBase()+'/api/scripts/limits').then(r=>r.json())`);
            if(usage.running || usage.queued) throw Error('Stop left jobs behind');
        };
        await idle();
        writeFileSync(hold,'');
        await expand('waiting');
        for(const place of ['tr[data-case] button','[aria-label="Test results"] [role=status] button']) {
            await button('Open','tr[data-case] button');
            await until('running case',`document.querySelector('[aria-label="Test results"] [role=status]')?.innerText.includes('Opening a case of waiting') &&
                document.querySelector('[aria-label="Test results"] [role=status]').innerText.includes('1 of ') &&
                ![...document.querySelectorAll('button')].some(b=>b.innerText.trim()==='Run all')`);
            await button('Stop',place);
            await until('stopped case',done+` && [...document.querySelectorAll('button')].some(b=>b.innerText.trim()==='Run all' && !b.disabled)`);
            await idle();
        }
        console.log('Stopped a case while it was opening');
        await click('[title="Settings"]');
        await evaluate(`{const s=document.querySelector('[aria-label="Default workers"]');s.value='1';s.dispatchEvent(new Event('change',{bubbles:true}));}`);
        await button('Save test limits');
        await until('saved limits',`document.querySelector('[aria-label="Parallel tests"] [role=status]')?.innerText.startsWith('Saved') &&
            window.electronAPI.getPreferences().then(p=>p.testLimits.workers===1)`);
        await click('[aria-label="Close settings"]');
        await until('limit in effect',`document.querySelector('[aria-label="Workers"]').value==='1'`);
        console.log('Stopped an endless test, then saved a limit of one worker');

        // A passing comparison only means that RTL reproduced the model, even
        // when both missed a Python expectation. Check live and saved results.
        await home();
        const badFile=join(mkdtempSync(join(tmpdir(),'flow-failed-')),'frequency_translator.flow');
        const failing=single[0].script+'\nassert False, "Unexpected phase"\n';
        const mixed=single[0].script.replace('# flow:script-v1', '# flow:script-v1\np = sweep(offset=[0, 1])')
            +'\nassert p.offset == 0, "Bad offset"\n';
        writeFileSync(badFile,JSON.stringify({...project,tests:[
            {...single[0],script:failing},{id:'mixed',name:'mixed',script:mixed}
        ]}));
        dialog.showOpenDialog=async()=>({canceled:false,filePaths:[badFile]});
        const verifyFailure=async()=>{
            await until('test failure alongside matching RTL',results+".innerText.includes('2 failed') && "+results+".innerText.includes('Matches model') && "+done,60000);
            await expand('phase_sweep');
            await until('failed assertion detail',results+".querySelector('.test-failure-note')?.innerText.includes('Unexpected phase')");
            const boldRed=selector=>evaluate(`(()=>{
                const root=${results}, el=root.querySelector(${JSON.stringify(selector)});
                if(!el)return false;
                const style=getComputedStyle(el);
                const [r,g,b]=style.color.match(/\\d+/g).map(Number);
                return Number(style.fontWeight)>=700 && r>g && r>b;
            })()`);
            if(!await boldRed('tbody td:nth-child(2)') || !await boldRed('.test-failure-note .test-failure'))
                throw Error('Failed assertion lost its emphasis');
            await expand('mixed');
            await until('failed sweep case',table+"?.querySelectorAll('tr[data-case]').length===2");
            if(!await boldRed('tr[data-case="1"] td.test-failure') || !await evaluate(table+".innerText.includes('Bad offset')"))
                throw Error('Missing failed case');
        };
        await open(2);
        await button('Run all with co-simulation');
        await verifyFailure();
        await home();
        await open(2);
        await verifyFailure();
        console.log('Assertion failures stayed visible alongside RTL matches, including saved sweep cases');

        return;
    }
    await until('four starter projects', `[...document.querySelectorAll('[role="tabpanel"] button small')]
        .map(e=>e.parentElement.textContent.trim()).sort().join('|')===
        'boxcar_moving_sum · 3 tests|channel_fir30 · 5 tests|frequency_translator · 4 tests|sap_8bit · 5 tests'`);
    if (process.argv.includes('--timing')) {
        await button('Modules','[role="tablist"] button');
        await button('difi_core','[role="tabpanel"] button');
        await until('duplex graph', "document.body.innerText.includes('receiver') && document.body.innerText.includes('transmitter')");
        await button('Synthesis','[aria-label="Workspace"] button');
        const panel='[aria-label="Synthesis utilization"]';
        await until('synthesis tool', `[...document.querySelectorAll('button')].some(b=>b.textContent==='Run Synthesis'&&!b.disabled)`);
        await until('aligned synthesis controls', `(() => {
            const actions = [...document.querySelectorAll('.synth-actions button')];
            if (actions.length !== 3 || !actions[1].disabled) return false;
            const fields = document.querySelectorAll('.synth-fields select, .synth-fields input[type=number]');
            return fields.length === 3 && actions.every((button, i) => {
                const field = fields[i].getBoundingClientRect(), action = button.getBoundingClientRect();
                return field.height > 0 && field.height === action.height &&
                    (fields[0].getBoundingClientRect().top !== fields[2].getBoundingClientRect().top || (field.left === action.left && field.width === action.width));
            });
        })()`);
        await button('Run Synthesis',panel+' button');
        await until('Kintex estimate', `document.body.innerText.includes('Logic depth')`);
        await until('hierarchy', `document.body.innerText.includes('Resources by module')`);
        const file=join(app.getPath('userData'),'timing.json');
        dialog.showSaveDialog=async()=>({canceled:false,filePath:file});
        dialog.showOpenDialog=async()=>({canceled:false,filePaths:[file]});
        await button('Save report',panel+' button');
        await until('saved synthesis report', `document.body.innerText.includes('timing.json')`);
        await evaluate(`{const s=document.querySelector('[aria-label="Synthesis target"]'); s.value='vivado';s.dispatchEvent(new Event('change',{bubbles:true}));}`);
        await until('stale part', `document.body.innerText.includes('Graph or settings changed')`);
        await button('Open report',panel+' button');
        await until('reopened synthesis report', `!document.body.innerText.includes('Graph or settings changed')`);
        await button('Results','[aria-label="Workspace"] button');
        await button('Synthesis','[aria-label="Workspace"] button');
        await until('retained report', `document.body.innerText.includes('timing.json')`);
        await click('[aria-label="Expand synthesis report"]');
        await click('[aria-label="Show graph beside synthesis"]');
        await click(panel+' .synth-paths > summary');
        await click(panel+' .synth-path > summary');
        await button('Highlight on graph',panel+' button');
        await until('mapped graph', `document.querySelector('.react-flow__node[style*="outline:"]')!==null`);
        console.log('Kintex estimate, hierarchy and graph highlight passed');
        await button('receiver /',panel+' button');
        await until('nested selection', `document.querySelector('.react-flow__node.selected')!==null`);
        if(await evaluate("document.body.innerText.includes('Graph or settings changed')")) throw Error('Navigating invalidated timing');
        if(await evaluate("!!document.querySelector('option[value=ecp5]')")) {
            await evaluate(`{const s=document.querySelector('[aria-label="Synthesis target"]'); s.value='ecp5';s.dispatchEvent(new Event('change',{bubbles:true}));}`);
            await until('stale estimate', `document.body.innerText.includes('Graph or settings changed')`);
            await button('Run Synthesis',panel+' button');
            await until('ECP5 timing', `document.body.innerText.includes('Worst slack')`);
            console.log('Routed ECP5 out of context');
        }
        return;
    }
    if (process.argv.includes('--difi')) {
        if (page.isDevToolsOpened()) throw Error('Unexpected DevTools on desktop startup');
        if (await evaluate(`performance.getEntriesByType('resource').some(r=>/\\/(ip|coreModules)\\/.*[.]json$/.test(r.name))`))
            throw Error('Home loaded full graph files before selection');
        await button('Modules', '[role="tablist"] button');
        await evaluate(`document.querySelector('[aria-label="Open docs for difi_core"]').click()`);
        await until('DIFI reference', `document.querySelector('dialog article')?.innerText.includes('signed_loopback')`);
        await click('dialog .block-preview');
        await until('DIFI pins', `document.querySelector('dialog .block-zoom:popover-open')?.innerText.includes('tx_information_class')`);
        await click('dialog .block-zoom button');
        await until('DIFI preview', `!document.querySelector(':popover-open') && document.querySelector('dialog[open] article')`);
        await button('Close', 'dialog .ref-bar button');
        await button('difi_tx', '[role="tabpanel"] button');
        await until('DIFI graph', "document.body.innerText.includes('metadata') && document.body.innerText.includes('pack_iq')");
        await evaluate(`document.querySelector('[title="Open block library"]')?.click()`);
        await button('Modules', '.block-library button');
        await until('DIFI docs link', `document.querySelector('.library-row [aria-label="Open docs for difi_tx"]') !== null`);
        await evaluate(`document.querySelector('.library-row [aria-label="Open docs for difi_tx"]').click()`);
        await until('TX reference', `document.querySelector('dialog article')?.innerText.includes('iq_stream')`);
        await button('Close', 'dialog .ref-bar button');
        await until('DIFI library card', "[...document.querySelectorAll('[data-library-card]')].some(el=>el.innerText.includes('DIFI transmitter'))");
        await button('Results', '[aria-label="Workspace"] button');
        await until('five DIFI tests', `document.querySelectorAll('[aria-label="Test results"] tbody').length===5`);
        await button('Run all', '[aria-label="Test results"] button');
        await until('DIFI suite', `document.querySelector('[aria-label="Test results"]').innerText.includes('5 passed')`);
        await button('Flowgraph', '[aria-label="Workspace"] button');
        await button('Show HDL');
        await until('DIFI Verilog', `document.body.innerText.includes('HDL up to date')`);
        console.log('Opened DIFI standalone, ran five tests and generated Verilog');
        // Switch modules through Home so a hidden Electron reload cannot stall graph layout.
        await click('button[title="Home"]');
        await until('home', `document.body.innerText.includes('Open Project')`);
        await button('Modules', '[role="tablist"] button');
        await button('difi_core', '[role="tabpanel"] button');
        await until('duplex graph', "document.body.innerText.includes('receiver') && document.body.innerText.includes('transmitter')");
        await button('Show HDL');
        await until('duplex Verilog', `document.body.innerText.includes('HDL up to date')`);
        const saved = new Promise(resolve => page.session.once("will-download", (_, item) => {
            item.setSavePath(join(app.getPath("userData"), "difi_subsystem.zip"));
            item.once("done", (_, state) => resolve(state));
        }));
        await button("Export AXI");
        await click('dialog[open] input[aria-label="Two I/Q lanes"]');
        await until("64-bit packet width", `document.querySelector('dialog[open] select:disabled')?.value === '64'`);
        await button("Download ZIP");
        if (await saved !== "completed") throw Error("DIFI hardware export failed");
        await button('Results', '[aria-label="Workspace"] button');
        await until('duplex tests', `document.body.innerText.includes('width_sweep')`);
        await button('Run all', '[aria-label="Test results"] button');
        await until('duplex results', `document.querySelector('[aria-label="Test results"]').innerText.includes('3 passed')`);
        console.log('Generated duplex Verilog and ran both loopbacks and the width sweep');
        return;
    }
    if (process.argv.includes('--catalog')) {
        const file=join(__dirname,'public/coreModules/dds_synthesizer.json');
        dialog.showOpenDialog=async()=>({canceled:false,filePaths:[file]});
        await button('Open Project');
        await button('Results','[aria-label="Workspace"] button');
        await until('imported testbenches', `document.querySelectorAll('[aria-label="Test results"] tbody').length===3 &&
            document.body.innerText.includes('quarter_turns') && document.body.innerText.includes('phase_offset')`);
        console.log('Opened DDS from the source catalog with all three tests');
        await click('button[title="Home"]');
        await until('home', `document.body.innerText.includes('Open Project')`);
        await button('Examples', '[role="tablist"] button');
        await button('sap_8bit', '[role="tabpanel"] button');
        await button('Vectors', '[aria-label="Workspace"] button');
        const sets = `document.querySelector('[aria-label="Saved vector sets"]')`;
        await until('SAP vector sets', `Array.from(${sets}?.options ?? []).some(o => o.value === 'Ben Eater · 28 + 14' && !o.disabled)`);
        await evaluate(`{const s=${sets}; s.value='Ben Eater · 28 + 14'; s.dispatchEvent(new Event('change',{bubbles:true}));}`);
        await until('loaded SAP program', `${sets}.value === 'Ben Eater · 28 + 14'`);
        await button('Run vector', '.vector-panel button');
        await until('SAP recording', `document.querySelector('[aria-label="Recorded clock"]')?.value === '1'`);
        await evaluate(`document.querySelector('.vector-wave').dispatchEvent(new KeyboardEvent('keydown',{key:'End',bubbles:true}))`);
        await until('SAP sum', `document.querySelector('[aria-label="Recorded clock"]')?.value === '32' &&
            document.querySelector('.flow-value[data-source="processor"][data-port="dout_4"]')?.textContent === '42'`);
        console.log('Ran the saved addition program from the SAP example');
        return;
    }
    if (process.argv.includes('--counter')) {
        const name = process.argv[process.argv.indexOf('--counter') + 1];
        await button('Modules', '[role="tablist"] button');
        await button(name, '[role="tabpanel"] button');
        await until('state is a Delay', `document.querySelector('[data-id="state"] .block-type')?.textContent === 'Delay' &&
            document.querySelector('[data-id="state"] .top-full')?.textContent.includes('state')`);
        await button('Results','[aria-label="Workspace"] button');
        await until('counter test', `document.querySelector('[aria-label="Test results"]')?.innerText.includes('terminal_count')`);
        await button('Run all', '[aria-label="Test results"] button');
        await until('counter passed', `document.querySelector('[aria-label="Test results"]').innerText.includes('1 passed')`);
        console.log(name+' terminal_count passed');
        return;
    }
    if (process.argv.includes('--fir')) {
        await button('channel_fir30', '[role="tabpanel"] button');
        await button('Results','[aria-label="Workspace"] button');
        await until('five FIR tests', `document.querySelectorAll('[aria-label="Test results"] tbody').length===5`);
        await button('Run all', '[aria-label="Test results"] button');
        await until('FIR suite', `document.querySelector('[aria-label="Test results"]').innerText.includes('5 passed')`);
        if (process.argv.includes('--waveform')) {
            await click('tbody button[aria-expanded=false]');
            await button('Waveform','tbody button');
            await until('FIR waveform', `document.querySelector('[aria-label="VCD waveform viewer"] [role=status]')?.innerText.includes('VCD loaded')`);
            console.log('Loaded the FIR impulse waveform in Surfer');
            return;
        }
        await evaluate(`[...document.querySelectorAll('tbody button[aria-expanded]')].find(b=>b.textContent.includes('tone_comb')).click()`);
        await button('Plots','tbody button');
        await until('FIR response curve', `document.body.innerText.includes('FIR response') &&
            document.querySelector('svg[aria-label^="Tone comb"] path[d^="M"]')?.getAttribute('d').length>10000`);
        console.log('All five FIR tests passed and the response overlay rendered');
        return;
    }
    await button('frequency_translator', '[role="tabpanel"] button');
    await until('editor font', `[...document.fonts].some(f=>f.family==='Departure' && f.status==='loaded')`);
    await until('outlined graph blocks', `document.querySelectorAll('.flow-block').length > 0 && getComputedStyle(document.querySelector('.flow-block')).outlineStyle === 'solid'`);
    await until('wired translator graph', "!!document.querySelector('.react-flow__edge-path')");
    if (process.argv.includes('--desktop')) {
        const {readFileSync, writeFileSync, renameSync} = require('node:fs');
        const parent = mkdtempSync(join(tmpdir(), 'flow-desktop-'));
        dialog.showOpenDialog = async () => ({canceled:false,filePaths:[parent]});

        // Simulate a failed health check, then use the real button, process and vector client.
        page.session.webRequest.onBeforeRequest((details,done)=>done({cancel:details.url.startsWith(base+'/health')}));
        await until('restart action', '!!document.querySelector(\'button[title="Restart flow-build"]\')');
        page.session.webRequest.onBeforeRequest(null);
        await click('button[title="Restart flow-build"]');
        await until('reconnected', `document.querySelector('[aria-label="Backend connection"]')?.textContent === 'Local'`);
        console.log('Connection badge restarted the hardware backend');
        await button('Vectors', '[aria-label="Workspace"] button');
        await click('.vector-panel details:has([aria-label="Number of clocks to step"]) summary');
        await button('Step 1 clock');
        await until('first clock after restart', `document.querySelector('[aria-label="Vector position"] strong')?.textContent === 'Clock 1'`);
        console.log('Stepped the original graph after restart');
        await button('Flowgraph', '[aria-label="Workspace"] button');

        await click('button[data-library-state="linked"]');
        await button('Break library link','dialog[open] button');
        await until('modified example', `!!document.querySelector('[data-library-state="detached"]')`);
        let canceled = false;
        dialog.showMessageBox = async () => { canceled = true; return {response:0}; };
        app.quit();
        await waitFor('quit canceled', ()=>canceled);
        await until('backend still running', "fetch(window.electronAPI.getApiBase()+'/health/').then(r=>r.ok)");
        console.log('Canceled quit without stopping the backend');

        // Leaving a nested canvas must not carry its parent into a new document.
        dialog.showMessageBox = async () => ({response:1});
        const crumb = '[aria-label="Hierarchy breadcrumb"] [aria-current="page"]';
        await evaluate(`document.querySelector('.react-flow__node[data-id="nco"] .flow-block').dispatchEvent(new MouseEvent('dblclick',{bubbles:true}))`);
        await until('inner canvas', `document.querySelector('${crumb}')?.innerText === 'nco'`);
        await click('button[title="Home"]');
        await button('New Project');
        await button('Choose folder');
        await button('Create Project');
        await until('fresh project', `document.querySelector('${crumb}')?.innerText === 'my_project'`);
        const project = join(parent,'my_project','my_project.flow');
        const edit = {...JSON.parse(readFileSync(project,'utf8')),name:'edited_externally'};
        writeFileSync(project+'.tmp', JSON.stringify(edit));
        renameSync(project+'.tmp',project);
        await button('Reload graph');
        await until('updated project', `document.querySelector('${crumb}')?.innerText === 'edited_externally'`);
        await click(crumb);
        const field = 'document.querySelector(\'[aria-label="Verilog module name"]\')';
        await until('reloaded project',field+"?.value === 'edited_externally'");
        await evaluate(`(() => {
            const input = ${field};
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'saved_on_close');
            input.dispatchEvent(new Event('input',{bubbles:true}));
        })()`);
        await evaluate(field+".dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}))");
        await until('rename', `document.querySelector('${crumb}')?.innerText === 'saved_on_close'`);
        const win = BrowserWindow.fromWebContents(page);
        // Linux and Windows request quit as soon as the last window closes.
        const deferQuit = event=>event.preventDefault();
        app.on('before-quit',deferQuit);
        try {
            win.close();
            await waitFor('native window close',()=>win.isDestroyed());
        } finally {
            app.off('before-quit',deferQuit);
        }
        const saved = JSON.parse(readFileSync(join(parent,'my_project','my_project.flow'),'utf8'));
        if (saved.name!=='saved_on_close' || saved.graph.nodes.length || saved.graph.edges.length)
            throw Error('New project did not flush an isolated root on close');
        console.log('Restart, canceled quit, nested project switch, project reload and close-time save passed');
        return;
    }
    if (process.argv.includes('--detach')) {
        dialog.showMessageBoxSync = (_window, options) => {
            if(options.buttons?.[1] !== 'Discard changes') throw Error('Unexpected dialog');
            return 1;
        };
        const badge = 'button[data-library-state="linked"]';
        await click(badge);
        await button('Cancel','dialog[open] button');
        await click(badge);
        await button('Break library link','dialog[open] button');
        await until('detached copy', `!!document.querySelector('[data-library-state="detached"]') && !!document.querySelector('.react-flow__edge-path')`);
        await evaluate("window.dispatchEvent(new KeyboardEvent('keydown',{key:'z',ctrlKey:true}))");
        await until('undo restores link', `!!document.querySelector('button[data-library-state="linked"]')`);
        console.log('Canceled, confirmed and undid detaching a linked module');
        return;
    }
    if (process.argv.includes('--vivado-settings')) {
        // Exercise discovery only. No tool is executed.
        const executable = process.execPath;
        dialog.showOpenDialog = async () => ({canceled:false,filePaths:[executable]});
        await click('[title="Settings"]');
        await click('[aria-label="Browse for Vivado"]');
        await until('Vivado selection', `document.querySelector('#vivado-path').value === ${JSON.stringify(executable)}`);
        await button('Save synthesis paths');
        await until('saved Vivado path', 'window.electronAPI.getPreferences().then(p=>p.synthesisVivadoPath === '+JSON.stringify(executable)+')');
        await click('[aria-label="Close settings"]');
        await button('Synthesis','[aria-label="Workspace"] button');
        await until('Vivado target', `!!document.querySelector('option[value="vivado"]')`);
        await evaluate(`{const s=document.querySelector('[aria-label="Synthesis target"]');s.value='vivado';s.dispatchEvent(new Event('change',{bubbles:true}));}`);
        await until('custom FPGA part', `!!document.querySelector('input[aria-label="FPGA part"]')`);
        await evaluate(`{const input=document.querySelector('input[aria-label="FPGA part"]');
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'xczu7ev-ffvc1156-2-e');
            input.dispatchEvent(new Event('input',{bubbles:true}));}`);
        await until('custom part retained', `document.querySelector('input[aria-label="FPGA part"]').getAttribute('value')==='xczu7ev-ffvc1156-2-e'`);
        await evaluate('window.electronAPI.restartBackend()');
        await waitFor('Vivado backend discovery', async () => {
            try {
                const response = await evaluate(`fetch(window.electronAPI.getApiBase()+'/api/synthesis/targets').then(r=>r.json())`);
                return response.targets.some(t=>t.id==='vivado' && t.available);
            } catch {return false;}
        });
        console.log('Custom part and Vivado path discovery passed');
        return;
    }
    await button('Vectors', '[aria-label="Workspace"] button');
    const position = `document.querySelector('[aria-label="Vector position"] strong')?.textContent`;
    const clockControls = '.vector-panel details:has([aria-label="Number of clocks to step"])';
    const vectorGrid = `(() => {
        const buttons = [...document.querySelectorAll('.vector-actions button')].map(b => b.getBoundingClientRect());
        if (buttons.length !== 4) return false;
        const [step, run, plot, wave] = buttons;
        return step.width > 0 && step.right < run.left && step.bottom < plot.top &&
            step.left === plot.left && run.left === wave.left && step.top === run.top && plot.top === wave.top &&
            buttons.every(b => b.height === step.height && Math.abs(b.width - step.width) < 1);
    })()`;
    await until('aligned vector controls before stepping', vectorGrid);
    await evaluate(`{
        const x=document.querySelector('[aria-label="Stimulus vector for x"]');
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(x,'3+4j, 5+6j, 7+8j');
        x.dispatchEvent(new Event('input',{bubbles:true}));
    }`);
    const wireValues = "[...document.querySelectorAll('.flow-value')].map(e=>e.textContent)";
    const stepped = [];
    await click(clockControls+' summary');
    for (const edge of [1, 2]) {
        await button('Load inputs');
        await until('settled inputs', position + " === 'Before edge " + edge + "'");
        await button('Step 1 clock');
        await until('one rising edge', position + " === 'Clock " + edge + "'");
        await until('aligned vector controls with results', vectorGrid);
        stepped.push(await evaluate(wireValues));
        const inspect = '[aria-label="Inspect registered values"]';
        await until('sample shown by default', `document.querySelector('${inspect}')?.checked===false`);
        await click(inspect);
        await until('inspect captured state', `document.querySelector('${inspect}').checked`);
        if (await evaluate(position) !== 'Clock ' + edge) throw Error('Inspecting the register advanced the clock');
    }
    await click(clockControls+' summary');
    await until('restore sample on collapse', `document.querySelector('[aria-label="Inspect registered values"]')?.checked===false`);
    const wave = '[aria-label="Hardware waveform viewer"]';
    const checkClock = n => waitFor('recorded clock '+n, async () => {
        const clock=await evaluate(`document.querySelector('[aria-label="Recorded clock"]')?.value`);
        return Number(clock)===n && await evaluate(position)==='Clock '+n &&
            JSON.stringify(await evaluate(wireValues))===JSON.stringify(stepped[n-1]);
    });
    if (!stepped[0].length || stepped[0].join()===stepped[1].join()) throw Error('Expected different vector samples');
    await button('Waveform', '.vector-panel button');
    await until('waveform below graph', `(() => {
        const graph=document.querySelector('.react-flow')?.getBoundingClientRect();
        const viewer=document.querySelector('${wave}')?.getBoundingClientRect();
        return graph?.height>0 && viewer?.height>0 && viewer.top>=graph.bottom;
    })()`);
    await click('[aria-label="Previous recorded clock"]');
    await checkClock(1);
    await click('[aria-label="Return to live simulation"]');
    await checkClock(2);
    await button('Run vector', '.vector-panel button');
    await checkClock(1);
    await click('[aria-label="Next recorded clock"]');
    await checkClock(2);
    await click('[aria-label="Close waveform"]');
    await until('return to live clock', position + " === 'Clock 2' && !document.querySelector('.vector-wave')");
    await button('Step 1 clock');
    await until('live step after replay', position + " === 'Clock 3'");
    await button('Restart', '.vector-panel button');
    await until('clock reset', position + " === 'Clock 0'");
    await button('Testbench', '[aria-label="Workspace"] button');
    await click('[aria-label="Run Python script"]');
    // A test that produces plots opens its plot tab. Return to the results table.
    await until('Results workspace', `document.querySelector('[aria-label="Workspace"] [aria-current="page"]')?.textContent === 'Results'`);
    await button('Results', '[aria-label="Workspace"] button');
    const status = `document.querySelector('[aria-label="Test results"] tbody tr')?.cells[1].textContent.trim()`;
    await until('translator result', `['Pass','Fail','Error'].includes(${status})`);
    if (await evaluate(status) !== 'Pass') throw Error('translator testbench failed');
    const clocks = await evaluate(`document.querySelector('[aria-label="Test results"] tbody tr').cells[3].innerText.trim()`);
    if (clocks !== '258') throw Error('Unexpected clock count ' + clocks);
    console.log('Frequency translator passed for 258 clocks');
    if (process.argv.includes('--coverage')) {
        await until('Verilator detected', `!document.querySelector('[aria-label="RTL simulator"]').disabled`);
        await evaluate(`const select=document.querySelector('[aria-label="RTL simulator"]');
            select.value='verilator';select.dispatchEvent(new Event('change',{bubbles:true}))`);
        const toggle='[aria-label="Collect RTL line coverage"]';
        await click(toggle);
        await button('Run all with co-simulation');
        await until('progress with stop control', `document.querySelector('[aria-label="Test results"] [role=status]')?.innerText.includes('Stop')`);
        await until('comparison without coverage', `document.body.innerText.includes('4 RTL matched') && !document.querySelector('[aria-label="Test results"] [role=status]')`);
        if(await evaluate("!!document.querySelector('[aria-controls=coverage-report]')")) throw Error('Unexpected coverage report');
        await click(toggle);
        await button('Run all with co-simulation');
        await until('combined RTL coverage', `document.body.innerText.includes('Coverage report') && document.body.innerText.includes('4 RTL matched') && !document.querySelector('[aria-label="Test results"] [role=status]')`);
        await click('button[aria-controls="coverage-report"]');
        await until('uncovered lines', `document.body.innerText.includes('4/4 tests') && document.body.innerText.includes('Uncovered lines') && document.body.innerText.includes('frequency_translator.v')`);
        console.log(await evaluate(`document.body.innerText.split('\\n').find(s=>s.includes('Coverage report'))`));
    }
    if (process.argv.includes('--rtl')) {
        await evaluate(`document.querySelector('[aria-label="Test results"] tbody button[aria-expanded=false]')?.click()`);
        await until('Icarus detected', `document.querySelector('[aria-label="RTL simulator"]')?.value === 'icarus' && !document.querySelector('[aria-label="RTL simulator"]').disabled`);
        await button('Check RTL');
        await until('Icarus replay', `document.querySelector('[aria-label="RTL comparison"]')?.innerText.includes('Matched · Current')`);
        await until('actual simulator output', `document.querySelector('[aria-label="Simulator output"]')?.innerText.includes('flow_cocotb.replay_vectors passed')`);
        console.log('Icarus matched both outputs for 258 clocks');
    }
    await button('Flowgraph', '[aria-label="Workspace"] button');
    await button('Show HDL');
    // Monaco only renders visible lines. Reveal a specific assignment even
    // when the first linked line is below the fold on a short display.
    await until('generated Verilog',`document.body.innerText.includes('HDL up to date') && !!document.querySelector('[aria-label="Linked HDL"] .view-line')`);
    await evaluate(`document.querySelector('.react-flow__node[data-id="mixer"]').dispatchEvent(
        new KeyboardEvent('keydown',{key:'Enter',bubbles:true}))`);
    await until('linked mixer assignment',`!!document.querySelector('[aria-label="Linked HDL"] .rtl-linked') &&
        document.querySelector('[aria-label="Linked HDL"]').innerText.includes('Show block · mixer')`);
    console.log('Generated Verilog linked to graph');
}
run().then(() => { passed = true; }).catch(error => console.error(error)).finally(finish);
