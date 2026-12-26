import {mkdtempSync, readFileSync, mkdirSync, copyFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {join, resolve} from 'node:path';
import {tmpdir} from 'node:os';
import builder from 'electron-builder';
import {linuxOptions} from './linux.mjs';
import {bootstrapUv} from '../bootstrap-uv.mjs';

const work = mkdtempSync(join(tmpdir(), 'flow-pack-'));
const uv = join(work, process.platform === 'win32' ? 'uv.exe' : 'uv');
await bootstrapUv(uv);
execFileSync(process.platform === 'win32' ? 'python' : 'python3',
    ['scripts/native/stage.py', work, uv, process.platform + '-' + process.arch], {stdio:'inherit'});
const version = JSON.parse(readFileSync('flow-hdl/package.json')).version;
if (process.env.GITHUB_REF_TYPE === 'tag' && process.env.GITHUB_REF_NAME !== 'v'+version)
    throw Error('Tag must match v'+version);
const files = await builder.build({
    projectDir: join(work, 'app'), publish:'never',
    config: {
        appId:'org.flowhdl.desktop', productName:'FlowHDL',
        electronVersion:JSON.parse(readFileSync('flow-hdl/node_modules/electron/package.json')).version,
        artifactName:'FlowHDL-${version}-${os}-${arch}.${ext}',
        directories:{output:join(work,'out')}, npmRebuild:false,
        icon:resolve('flow-hdl/public/branding/icon.png'),
        extraResources:[{from:join(work,'runtime'), to:'runtime'}],
        mac:{
            target:'dmg', category:'public.app-category.developer-tools',
            // Without a publisher identity, seal the finished bundle with an ad hoc signature.
            identity:process.env.CSC_NAME || '-', forceCodeSigning:true,
        },
        win:{target:'nsis'},
        // Use the ZIP extractor for the bundled Python tree. No differential updates.
        nsis:{oneClick:false,perMachine:false,runAfterFinish:false,useZip:true,differentialPackage:false},
        ...(process.platform === 'linux' ? linuxOptions(process.env.FLOW_LINUX_TARGET) : {}),
    },
});
const installers = files.filter(file => /\.(exe|dmg|AppImage|deb)$/.test(file));
if (installers.length !== 1) throw Error('Expected one native installer');
mkdirSync('release', {recursive:true});
copyFileSync(installers[0],join('release',installers[0].split(/[\\/]/).pop()));
console.log('Staging directory:',work);
