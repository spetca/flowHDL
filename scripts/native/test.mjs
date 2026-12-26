// Exercise the shipped executable in a fresh profile without developer tools on PATH.
import {execFileSync,spawn} from 'node:child_process';
import {copyFileSync,existsSync,mkdtempSync,readdirSync,readFileSync,chmodSync,mkdirSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {setTimeout as delay} from 'node:timers/promises';
import assert from 'node:assert/strict';

const dir=mkdtempSync(join(tmpdir(),'flow-install-'));
const profile=join(dir,'profile');
const win=process.platform==='win32';
const mac=process.platform==='darwin';
const files=readdirSync('release').filter(f=>/\.(exe|dmg|AppImage|deb)$/.test(f));
assert.equal(files.length,1,'Use a clean release directory with one installer');
const installer=resolve('release',files[0]);
const deb=installer.endsWith('.deb');
if (process.platform === 'linux') {
    assert.notEqual(process.getuid(),0,'Test the installed app as a regular user');
}
let exe;
if(mac){
    const volume=join(dir,'volume');
    execFileSync('hdiutil',['attach','-readonly','-nobrowse','-mountpoint',volume,installer]);
    const app=join(dir,'FlowHDL.app');
    try { execFileSync('ditto',[join(volume,'FlowHDL.app'),app]); }
    finally { execFileSync('hdiutil',['detach',volume]); }
    // A direct launch can succeed even when the DMG contains an invalid app bundle.
    execFileSync('/usr/bin/codesign',[
        '--verify','--deep','--strict','--verbose','-R=identifier "org.flowhdl.desktop"',app,
    ],{stdio:'inherit'});
    exe=join(app,'Contents/MacOS/FlowHDL');
}else if(win){
    execFileSync(installer,['/S','/D='+join(dir,'installed')],{timeout:180000});
    exe=join(dir,'installed','FlowHDL.exe');
}else if(deb){
    exe='/usr/bin/flowhdl';
    assert.ok(existsSync(exe),'Debian package did not install the desktop launcher');
    const desktop=readFileSync('/usr/share/applications/flowhdl.desktop','utf8');
    assert.doesNotMatch(desktop,/--no-sandbox/);
}else{
    chmodSync(installer,0o755);
    // Inspect the packaged launcher. Launch the actual image below so FUSE is tested.
    for (const pattern of ['AppRun','*.desktop']) {
        execFileSync(installer,['--appimage-extract',pattern],{cwd:dir,stdio:'ignore'});
    }
    const root=join(dir,'squashfs-root');
    assert.deepEqual(readFileSync(join(root,'AppRun')),readFileSync(new URL('./AppRun',import.meta.url)));
    const desktop=readdirSync(root).find(name=>name.endsWith('.desktop'));
    assert.ok(desktop,'Missing AppImage desktop entry');
    assert.doesNotMatch(readFileSync(join(root,desktop),'utf8'),/--no-sandbox/);
    exe=installer;
}
const env={...process.env};
for(const key of Object.keys(env)) if(/^(path|python.*|virtual_env|flow_.*|node_.*|vite_.*)$/i.test(key)) delete env[key];
env.PATH=win ? join(env.SystemRoot,'System32') : '/usr/bin:/bin';
delete env.APPDIR;
delete env.APPIMAGE;
delete env.APPIMAGE_EXTRACT_AND_RUN;
mkdirSync(profile);
// The flow command runs without the app. The AppImage offers it only in the terminal of the app.
const command=mac ? join(dir,'FlowHDL.app/Contents/Resources/runtime/bin/flow')
    : win ? join(dir,'installed','resources','runtime','bin','flow.cmd') : deb ? '/usr/bin/flow' : null;
if(command){
    copyFileSync('site/media/frequency_translator.flow',join(dir,'design.flow'));
    const flow=(...args)=>JSON.parse(win
        ? execFileSync(`"${command}" ${args.join(' ')}`,{cwd:dir,env,encoding:'utf8',shell:true})
        : execFileSync(command,args,{cwd:dir,env,encoding:'utf8'}));
    assert.equal(flow('test','design.flow','--case','3','--json').tests[0].status,'pass');
    assert.deepEqual(flow('add','design.flow','gain','spare','--json').openInputs,['spare']);
    console.log('The installed flow command passed');
}
const child=spawn(exe,['--user-data-dir='+profile,'--remote-debugging-port=0','--remote-debugging-address=127.0.0.1'],
    {env,cwd:dir,stdio:'inherit'});
let socket;
async function wait(label,fn){
    for(let n=0;n<300;n++){
        assert.equal(child.signalCode,null,'App received '+child.signalCode+' during '+label);
        assert.equal(child.exitCode,null,'App quit during '+label);
        if(await fn()) return;
        await delay(250);
    }
    throw Error('Timed out waiting for '+label);
}
try{
    const portFile=join(profile,'DevToolsActivePort');
    await wait('app launch',()=>existsSync(portFile));
    const port=Number(readFileSync(portFile,'utf8').split('\n')[0]);
    let page;
    await wait('packaged renderer',async()=>{
        const pages=await (await fetch('http://127.0.0.1:'+port+'/json/list')).json();
        return page=pages.find(p=>p.type==='page' && p.url.startsWith('file:') && p.url.includes('app.asar'));
    });
    socket=new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((resolve,reject)=>{socket.onopen=resolve;socket.onerror=reject;});
    let seq=0;
    async function evaluate(expression){
        const id=++seq;
        const response=await new Promise((resolve,reject)=>{
            const timer=setTimeout(()=>reject(Error('Renderer unresponsive')),15000);
            socket.onmessage=event=>{
                const msg=JSON.parse(event.data);
                if(msg.id===id){clearTimeout(timer);resolve(msg);}
            };
            socket.send(JSON.stringify({id,method:'Runtime.evaluate',params:{expression,returnByValue:true}}));
        });
        if(response.error || response.result.exceptionDetails) throw Error(JSON.stringify(response));
        return response.result.result.value;
    }
    async function click(selector,label=''){
        const target='[...document.querySelectorAll('+JSON.stringify(selector)+')].find(b=>!b.disabled && b.textContent.trim().startsWith('+JSON.stringify(label)+'))';
        await wait(label||selector,()=>evaluate('!!'+target));
        await evaluate(target+'.click()');
    }
    await wait('sandboxed editor preload',()=>evaluate('window.electronAPI?.sandboxed === true'));
    await click('[role="tabpanel"] button','frequency_translator');
    await click('[aria-label="Workspace"] button','Testbench');
    await click('[aria-label="Run Python script"]');
    await wait('simulation',()=>evaluate('document.querySelector(\'[aria-label="Workspace"] [aria-current="page"]\')?.textContent==="Results"'));
    await click('[aria-label="Workspace"] button','Results');
    await wait('test results',()=>evaluate('document.querySelector(\'[aria-label="Test results"] tbody tr\')?.cells[1].textContent.trim()==="Pass"'));
    assert.equal(await evaluate('document.querySelector(\'[aria-label="Test results"] tbody tr\').cells[3].innerText.trim()'),'258');
    await click('[aria-label="Workspace"] button','Flowgraph');
    await click('button','Show HDL');
    // Monaco only renders visible lines. Reveal a specific assignment even
    // when the first linked line is below the fold on a short display.
    await wait('generated Verilog',()=>evaluate(`document.body.innerText.includes('HDL up to date') && !!document.querySelector('[aria-label="Linked HDL"] .view-line')`));
    await evaluate(`document.querySelector('.react-flow__node[data-id="mixer"]').dispatchEvent(
        new KeyboardEvent('keydown',{key:'Enter',bubbles:true}))`);
    await wait('linked mixer assignment',()=>evaluate(`!!document.querySelector('[aria-label="Linked HDL"] .rtl-linked') &&
        document.querySelector('[aria-label="Linked HDL"]').innerText.includes('Show block · mixer')`));
    console.log('Installed Flow passed 258 clocks and generated linked Verilog');
}finally{
    socket?.close();
    child.kill();
}
