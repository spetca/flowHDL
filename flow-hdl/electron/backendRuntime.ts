import * as path from 'node:path';
import * as fs from 'node:fs';

/** The folder with the flow command, for the terminal. */
export const commandFolder=(packaged: boolean, resourcesPath: string, electronDirectory: string) =>
    packaged ? path.join(resourcesPath,'runtime','bin') : path.resolve(electronDirectory,'../..','flow-build','bin');

/** Put a folder first on PATH. Windows may spell the variable Path. */
export function withCommands(environment: NodeJS.ProcessEnv, folder: string): NodeJS.ProcessEnv {
    const name=Object.keys(environment).find(key=>/^path$/i.test(key)) ?? 'PATH';
    return {...environment,[name]:[folder,environment[name]].filter(Boolean).join(path.delimiter)};
}

/** Fixed bundle layout, independent of the repository and current working directory. */
export function backendLaunch(options: {
    packaged: boolean; resourcesPath: string; electronDirectory: string;
    platform: NodeJS.Platform; environment: NodeJS.ProcessEnv;
}) {
    const {packaged,resourcesPath,electronDirectory,platform}=options;
    const root=packaged ? path.join(resourcesPath,'runtime') : path.resolve(electronDirectory,'../..','flow-build');
    const backend=packaged ? path.join(root,'backend','flowbuild') : path.join(root,'flowbuild');
    const python=packaged
        ? path.join(root,'python',...(platform==='win32'?['python.exe']:['bin','python3']))
        : path.join(root,'.venv',...(platform==='win32'?['Scripts','python.exe']:['bin','python']));
    const entry=path.join(backend,'manage.py');
    const schemas=['block-contracts.v1.json','block-library.v1.json','synthesis-targets.v1.json'].map(name=>path.join(root,'schemas',name));
    for(const file of [python,entry,...(packaged?schemas:[])]) {
        if(!fs.existsSync(file) || !fs.statSync(file).isFile()) {
            throw new Error(`Flow ${packaged?'bundled':'development'} runtime is incomplete: missing ${file}. ${packaged?'Reinstall a complete application bundle.':'Install the backend environment before starting Flow.'}`);
        }
        if(packaged) {
            const relative=path.relative(fs.realpathSync(root),fs.realpathSync(file));
            if(relative==='..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
                throw new Error(`Bundled runtime file escapes its resource directory: ${file}`);
            }
        }
    }
    if(platform!=='win32') fs.accessSync(python,fs.constants.X_OK);
    const env: NodeJS.ProcessEnv={...options.environment,PYTHONPATH:backend};
    if(packaged) {
        delete env.PYTHONHOME;
        delete env.PYTHONUSERBASE;
        env.PYTHONNOUSERSITE='1';
        env.PYTHONDONTWRITEBYTECODE='1';
        env.FLOW_SCHEMA_DIR=path.join(root,'schemas');
        env.PATH=[path.dirname(python),env.PATH].filter(Boolean).join(path.delimiter);
    }
    return {python,entry,cwd:backend,env};
}
