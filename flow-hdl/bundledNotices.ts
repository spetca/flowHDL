import type {Plugin} from 'vite';
import {existsSync,readFileSync,readdirSync,realpathSync} from 'node:fs';
import {resolve,relative,isAbsolute,sep} from 'node:path';
import {createHash} from 'node:crypto';
import {packageLocation} from './bundleEvidence.ts';

type Supplement = {ecosystem:string;file:string;sha256:string;source:string;packages:{name:string;version:string}[]};
const hash=(bytes:Buffer)=>createHash('sha256').update(bytes).digest('hex');

export function collectBundledNotices(root:string, locations:string[]) {
    const texts=new Map<string,Buffer>();
    const supplementRoot=resolve(root,'../third_party/notices');
    const manifest=resolve(supplementRoot,'manifest.json');
    const supplements:Supplement[]=existsSync(manifest)?JSON.parse(readFileSync(manifest,'utf8')).entries:[];
    const readConfined=(base:string,file:string)=>{
        const path=realpathSync(resolve(base,file));
        const rel=relative(realpathSync(base),path);
        if(rel==='..'||rel.startsWith(`..${sep}`)||isAbsolute(rel)) throw Error('Notice path escapes its component');
        return readFileSync(path);
    };
    const packages=[...new Set(locations)].sort().map(location=>{
        if(!/^node_modules\//.test(location)||location.split('/').includes('..')) throw Error('Invalid package location');
        const base=resolve(root,location);
        const metadata=JSON.parse(readConfined(base,'package.json').toString('utf8'));
        const notices:{file:string;sha256:string;origin:string}[]=[];
        const add=(bytes:Buffer,origin:string)=>{
            const digest=hash(bytes);
            const file=`texts/${digest}.txt`;
            texts.set(file,bytes);
            notices.push({file,sha256:digest,origin});
        };
        for(const file of readdirSync(base,{withFileTypes:true})) {
            if(file.isFile()&&/^(licen[cs]e|copying|notice|copyright|third.?party.?notices)([._-]|$)/i.test(file.name)) {
                add(readConfined(base,file.name),file.name);
            }
        }
        for(const supplement of supplements.filter(s=>s.ecosystem==='npm'&&s.packages.some(p=>p.name===metadata.name))) {
            if(!supplement.packages.some(p=>p.name===metadata.name&&p.version===metadata.version)) throw Error(`Stale supplemental notice: ${metadata.name}`);
            const bytes=readConfined(supplementRoot,supplement.file);
            if(hash(bytes)!==supplement.sha256) throw Error(`Supplemental notice hash mismatch: ${metadata.name}`);
            add(bytes,supplement.source);
        }
        return {location,name:metadata.name,version:metadata.version,notices};
    });
    return {texts,manifest:{format:'flow-bundled-js-notices',version:1,
        scope:'Available texts for rendered JS packages; copied assets, native code and externals need separate review.',
        packages,missing:packages.filter(p=>!p.notices.length).map(p=>p.location)}};
}

export function bundledNotices():Plugin {
    let root:string;
    return {name:'flow-bundled-js-notices',apply:'build',
        configResolved(config){root=config.root;},
        generateBundle:{order:'post',handler(_options,bundle){
            const locations=Object.values(bundle).flatMap(item=>item.type==='chunk'
                ?Object.entries(item.modules).filter(([,m])=>m.renderedLength>0).map(([id])=>packageLocation(id)).filter((v):v is string=>v!==null):[]);
            const result=collectBundledNotices(root,locations);
            for(const [name,source] of result.texts) this.emitFile({type:'asset',fileName:`third-party/js/${name}`,source});
            this.emitFile({type:'asset',fileName:'third-party/js/index.json',source:JSON.stringify(result.manifest,null,2)+'\n'});
            if(result.manifest.missing.length) this.warn(`Missing JS notice texts: ${result.manifest.missing.join(', ')}; release review remains open.`);
        }},
    };
}
