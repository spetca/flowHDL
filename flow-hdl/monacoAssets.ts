import type {Plugin} from 'vite';
import {readFileSync, readdirSync} from 'node:fs';
import {createRequire} from 'node:module';
import {dirname, join} from 'node:path';

/** Ship the pinned upstream editor intact, including workers, languages and notices. */
export function monacoAssets(): Plugin {
    const root=dirname(createRequire(import.meta.url).resolve('monaco-editor/package.json'));
    const assets=new Map<string, Buffer>();
    const visit=(directory: string, prefix: string) => {
        for(const entry of readdirSync(directory,{withFileTypes:true})) {
            const name=`${prefix}${entry.name}`;
            if(entry.isDirectory()) visit(join(directory,entry.name),`${name}/`);
            else assets.set(name,readFileSync(join(directory,entry.name)));
        }
    };
    visit(join(root,'min'),'');
    for(const name of ['LICENSE','ThirdPartyNotices.txt']) assets.set(name,readFileSync(join(root,name)));
    return {
        name:'flow-local-monaco',
        configureServer(server) {
            server.middlewares.use((request,response,next)=>{
                const path=request.url?.split('?')[0];
                if(!path?.startsWith('/vendor/monaco/')) return next();
                const name=path.slice('/vendor/monaco/'.length);
                const source=assets.get(name);
                if(!source) return next();
                response.setHeader('Content-Type',name.endsWith('.js')?'text/javascript':name.endsWith('.css')?'text/css':name.endsWith('.ttf')?'font/ttf':'text/plain');
                response.end(source);
            });
        },
        generateBundle() {
            for(const [name,source] of assets) this.emitFile({type:'asset',fileName:`vendor/monaco/${name}`,source});
        },
    };
}
