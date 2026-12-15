import type {Plugin} from 'vite';
import {createHash} from 'node:crypto';

/** Map a bundler module ID to an npm lockfile location without leaking host paths. */
export function packageLocation(id: string): string | null {
    const normalized=id.replaceAll('\\','/');
    const start=normalized.indexOf('/node_modules/');
    if(start<0) return null;
    const path=normalized.slice(start+1).split('?')[0];
    const last=path.lastIndexOf('node_modules/')+'node_modules/'.length;
    const parts=path.slice(last).split('/');
    const name=parts[0].startsWith('@') ? parts.slice(0,2).join('/') : parts[0];
    return path.slice(0,last)+name;
}

/** JS chunk evidence only: copied assets, native binaries and externals need separate review. */
export function bundleEvidence(target: string): Plugin {
    return {
        name:`flow-bundle-evidence-${target}`,
        apply:'build',
        generateBundle: {
            order:'post',
            handler(_options,bundle) {
                const chunks=Object.values(bundle).filter(item=>item.type==='chunk').map(chunk=>({
                    file:chunk.fileName,
                    sha256:createHash('sha256').update(chunk.code).digest('hex'),
                    imports:[...chunk.imports,...chunk.dynamicImports].sort(),
                    packages:[...new Set(Object.entries(chunk.modules)
                        .filter(([,module])=>module.renderedLength>0)
                        .map(([id])=>packageLocation(id)).filter((name): name is string=>name!==null))].sort(),
                })).sort((a,b)=>a.file.localeCompare(b.file));
                this.emitFile({type:'asset',fileName:`bundle-evidence-${target}.json`,source:JSON.stringify({
                    format:'flow-bundle-evidence',version:1,target,
                    scope:'Rendered JavaScript modules only; not copied assets, native binaries, or external imports.',
                    chunks,
                },null,2)+'\n'});
            },
        },
    };
}
