import {app,ipcMain,type BrowserWindow,type WebContents} from 'electron';
import {createRequire} from 'node:module';
import {mkdtempSync,realpathSync,statSync,rmdirSync,rmSync,writeFileSync,renameSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {tmpdir,userInfo} from 'node:os';
import {randomUUID} from 'node:crypto';
import type {IPty} from 'node-pty';
import {commandFolder,withCommands} from './backendRuntime';

type Session={id:string; pty:IPty; scratch:string; pending:number};
const requireNative=createRequire(import.meta.url);
const dimension=(value:number,max:number)=>Number.isInteger(value) ? Math.max(2,Math.min(max,value)) : 80;

export function registerTerminal(getWindow:()=>BrowserWindow|null,electronDirectory:string,tools:()=>NodeJS.ProcessEnv) {
    let session:Session|undefined;
    function end(current:Session,kill:boolean) {
        if (session!==current) return;
        session=undefined;
        if (kill) {
            try {current.pty.kill();} catch { /* Already exited. */ }
        }
        // Remove only the snapshot. A user may have saved their own work here.
        try {rmSync(join(current.scratch,'signals.json'),{force:true});} catch { /* Already removed. */ }
        try {rmdirSync(current.scratch);} catch { /* Preserve user files. */ }
    }
    const trusted=(e:Electron.IpcMainEvent|Electron.IpcMainInvokeEvent)=>
        e.sender===getWindow()?.webContents && e.senderFrame===e.sender.mainFrame;
    function send(web:WebContents,current:Session,packet:{data:string}|{exit:number}) {
        if (session===current && !web.isDestroyed()) web.send('terminal:event',{id:current.id,...packet});
    }
    ipcMain.handle('terminal:start',(event,id:string,project:string|null,cols:number,rows:number)=>{
        if (!trusted(event) || typeof id!=='string' || !/^[a-f0-9-]{36}$/.test(id)) throw Error('Invalid terminal request');
        if (session) throw Error('A terminal is already running.');
        const web=event.sender;
        if (project!==null && (!/\.flow$/i.test(project) || !statSync(project).isFile())) throw Error('Save the project before opening its terminal.');
        const shell=process.platform==='win32'
            ? join(process.env.SystemRoot || 'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe')
            : userInfo().shell || '/bin/sh';
        const {spawn}=requireNative(app.isPackaged ? join(process.resourcesPath,'runtime','node-pty') : 'node-pty') as typeof import('node-pty');
        const scratch=mkdtempSync(join(tmpdir(),'flow-terminal-'));
        const cwd=project ? dirname(realpathSync(project)) : scratch;
        const signals=join(scratch,'signals.json');
        const env={...withCommands(process.env,commandFolder(app.isPackaged,process.resourcesPath,electronDirectory)),...tools(),TERM:'xterm-256color',COLORTERM:'truecolor',FLOW_PROJECT:project ?? '',FLOW_SIGNALS:signals};
        let pty:IPty;
        try {
            pty=spawn(shell,process.platform==='darwin'?['-l']:[],{
                name:'xterm-256color',cwd,cols:dimension(cols,500),rows:dimension(rows,200),env,
            });
        } catch (error) {rmSync(scratch,{recursive:true,force:true});throw error;}
        const current:Session={id,pty,scratch,pending:0};
        session=current;
        pty.onData(data=>{
            if (session!==current) return;
            current.pending+=data.length;
            if (current.pending>256*1024) pty.pause();
            send(web,current,{data});
        });
        pty.onExit(({exitCode})=>{send(web,current,{exit:exitCode});end(current,false);});
        return {cwd,signals,shell};
    });
    ipcMain.on('terminal:write',(e,id,data)=>{
        if (!trusted(e) || !session || session.id!==id || typeof data!=='string') return;
        session.pty.write(data);
    });
    ipcMain.on('terminal:ack',(e,id,length)=>{
        if (!trusted(e) || !session || id!==session.id || !Number.isSafeInteger(length) || length<=0) return;
        const before=session.pending;
        session.pending=Math.max(0,before-length);
        if (before>=65536 && session.pending<65536) session.pty.resume();
    });
    ipcMain.on('terminal:resize',(e,id,cols,rows)=>{
        if (!trusted(e) || !session || session.id!==id) return;
        try {session.pty.resize(dimension(cols,500),dimension(rows,200));}
        catch { /* A shell can exit during a resize. */ }
    });
    ipcMain.on('terminal:close',(e,id)=>{
        if (trusted(e) && session && session.id===id) end(session,true);
    });
    ipcMain.handle('terminal:attach',(e,id,text)=>{
        if (!trusted(e) || !session || session.id!==id) throw Error('Open a terminal first.');
        if (typeof text!=='string' || Buffer.byteLength(text)>64*1024*1024) throw Error('Choose a smaller capture (64 MiB maximum).');
        const file=join(session.scratch,'signals.json');
        const temp=file+'.'+randomUUID();
        writeFileSync(temp,text,{flag:'wx',mode:0o600});
        renameSync(temp,file);
    });
    return ()=>{if(session)end(session,true);};
}
