// Official astral-sh/uv release assets. Verify before extracting to a private directory.
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {mkdtempSync, renameSync, rmSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';

const targets = {
    'darwin-arm64': ['aarch64-apple-darwin', 'fcf0a9ea6599c6ae28a4c854ac6da76f2c889354d7c36ce136ef071f7ab9721f'],
    'darwin-x64': ['x86_64-apple-darwin', '171eb8c518313e157c5b4cec7b4f743bc6bab1bd23e09b646679a02d096a047f'],
    'linux-x64': ['x86_64-unknown-linux-gnu', '30ccbf0a66dc8727a02b0e245c583ee970bdafecf3a443c1686e1b30ec4939e8'],
    'linux-arm64': ['aarch64-unknown-linux-gnu', 'f71040c59798f79c44c08a7a1c1af7de95a8d334ea924b47b67ad6b9632be270'],
    'win32-x64': ['x86_64-pc-windows-msvc', 'eb02fd95d8e0eed462b4a67ecdd320d865b38c560bffcda9a0b87ec944bdf036'],
    'win32-arm64': ['aarch64-pc-windows-msvc', '79e1398ec98681b1b0494ed3485b0f4565e98a7db109a3f205d0fcdc6a1992f7']
};

export async function bootstrapUv(destination) {
    const target = targets[process.platform + '-' + process.arch];
    if (!target) throw Error('Install Python 3.11 or uv, then run npm start again.');
    const [triple, hash] = target;
    const win = process.platform === 'win32';
    const base = 'uv-' + triple;
    const asset = base + (win ? '.zip' : '.tar.gz');
    console.log('Downloading the Python installer from astral-sh/uv…');
    const response = await fetch('https://github.com/astral-sh/uv/releases/download/0.9.26/' + asset,
        {signal: AbortSignal.timeout(120000)});
    if (!response.ok) throw Error('uv download failed (HTTP ' + response.status + '). Install uv or Python 3.11 and retry.');
    const data = Buffer.from(await response.arrayBuffer());
    if (createHash('sha256').update(data).digest('hex') !== hash) throw Error('uv checksum mismatch. Download rejected.');
    const dir = mkdtempSync(destination + '-');
    try {
        writeFileSync(join(dir, asset), data);
        const tool = win ? 'uv.exe' : base + '/uv';
        execFileSync('tar', ['-xf', asset, tool], {cwd: dir});
        renameSync(join(dir, tool), destination);
    } finally {
        rmSync(dir, {recursive:true, force:true});
    }
}
