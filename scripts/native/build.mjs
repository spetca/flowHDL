import {mkdtempSync, readFileSync, mkdirSync, copyFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {join, resolve} from 'node:path';
import {tmpdir} from 'node:os';
import builder from 'electron-builder';
import {bootstrapUv} from '../bootstrap-uv.mjs';

const work = mkdtempSync(join(tmpdir(), 'flow-pack-'));
const uv = join(work, process.platform === 'win32' ? 'uv.exe' : 'uv');
await bootstrapUv(uv);
execFileSync(process.platform === 'win32' ? 'python' : 'python3',
    ['scripts/native/stage.py', work, uv, process.platform + '-' + process.arch], {stdio:'inherit'});
const version = JSON.parse(readFileSync('flow-hdl/package.json')).version;
if (process.env.GITHUB_REF_TYPE === 'tag' && process.env.GITHUB_REF_NAME !== 'v'+version)
    throw Error('Tag must match v'+version);
const deb = process.platform === 'linux' && process.env.FLOW_LINUX_TARGET === 'deb';
const files = await builder.build({
    projectDir: join(work, 'app'), publish:'never',
    config: {
        appId:'org.flowhdl.desktop', productName:'FlowHDL',
        electronVersion:JSON.parse(readFileSync('flow-hdl/node_modules/electron/package.json')).version,
        artifactName:'FlowHDL-${version}-${os}-${arch}.${ext}',
        directories:{output:join(work,'out')}, npmRebuild:false,
        icon:resolve('flow-hdl/public/branding/icon.png'),
        extraResources:[{from:join(work,'runtime'), to:'runtime'}],
        mac:{target:'dmg',category:'public.app-category.developer-tools'},
        win:{target:'nsis'},
        // Use the ZIP extractor for the bundled Python tree. No differential updates.
        nsis:{oneClick:false,perMachine:false,runAfterFinish:false,useZip:true,differentialPackage:false},
        deb:{packageName:'flowhdl', maintainer:'FlowHDL <742516+spetca@users.noreply.github.com>',
            artifactName:'FlowHDL-${version}-linux-amd64.deb'},
        linux:{target:deb ? 'deb' : 'AppImage',category:'Development',executableName:'flowhdl'},
    },
});
const installers = files.filter(file => /\.(exe|dmg|AppImage|deb)$/.test(file));
if (installers.length !== 1) throw Error('Expected one native installer');
mkdirSync('release', {recursive:true});
copyFileSync(installers[0],join('release',installers[0].split(/[\\/]/).pop()));
console.log('Staging directory:',work);
