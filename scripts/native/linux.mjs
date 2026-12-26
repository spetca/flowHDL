import {chmodSync, copyFileSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

export function linuxOptions(target = 'deb') {
    if (!['deb', 'AppImage'].includes(target)) throw Error('Set FLOW_LINUX_TARGET to deb or AppImage');
    const linux = {target, category:'Development', executableName:'flowhdl'};
    if (target === 'deb') {
        return {linux, deb:{
            packageName:'flowhdl',
            maintainer:'FlowHDL <742516+spetca@users.noreply.github.com>',
            artifactName:'FlowHDL-${version}-linux-amd64.deb',
            // Append to electron-builder's dependencies. Ubuntu 24.04 renamed the ALSA package.
            // The last entry puts the flow command on PATH.
            fpm:['--depends', 'libgbm1', '--depends', 'libasound2t64 | libasound2',
                fileURLToPath(new URL('./flow-deb', import.meta.url))+'=/usr/bin/flow'],
        }};
    }
    return {
        linux,
        // The stock desktop entry and AppRun can both disable Chromium's sandbox.
        appImage:{executableArgs:[]},
        async afterPack({appOutDir}) {
            // electron-builder copies the unpacked app over its default launcher.
            const launcher = join(appOutDir, 'AppRun');
            copyFileSync(new URL('./AppRun', import.meta.url), launcher);
            chmodSync(launcher, 0o755);
        },
    };
}
