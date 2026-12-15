// npm distributes node-pty's macOS spawn helper without its execute bit.
const fs = require('node:fs');
const path = require('node:path');
if (process.platform === 'darwin') {
    const base = path.dirname(require.resolve('node-pty/package.json'));
    for (const dir of ['build/Release','prebuilds/darwin-arm64','prebuilds/darwin-x64']) {
        const file = path.join(base,dir,'spawn-helper');
        if (fs.existsSync(file)) fs.chmodSync(file,0o755);
    }
}
