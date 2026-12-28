import {spawn} from "node:child_process";
import {mkdtemp, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import assert from "node:assert/strict";

const artifacts = await mkdtemp(join(tmpdir(), "flow-gui-smoke-"));
const chrome = spawn(process.env.FLOW_CHROME ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", [
    "--headless=new", "--remote-debugging-pipe", "--no-first-run", "--no-default-browser-check",
    `--user-data-dir=${join(artifacts, "profile")}`, "about:blank",
], {stdio: ["ignore", "ignore", process.env.GITHUB_ACTIONS ? "inherit" : "ignore", "pipe", "pipe"]});
let sequence = 0, buffer = "";
const pending = new Map();
const errors = [];
chrome.once("exit", (code, signal) => {
    for (const {reject, timer} of pending.values()) {
        clearTimeout(timer);
        reject(Error("Chrome exited before responding: " + (signal ?? code)));
    }
    pending.clear();
});
chrome.stdio[4].on("data", chunk => {
    buffer += chunk;
    while (buffer.includes("\0")) {
        const end = buffer.indexOf("\0");
        const message = JSON.parse(buffer.slice(0, end)); buffer = buffer.slice(end + 1);
        if (message.method === "Runtime.exceptionThrown") errors.push(message.params.exceptionDetails);
        if (pending.has(message.id)) {
            const {resolve, reject, timer} = pending.get(message.id); pending.delete(message.id); clearTimeout(timer);
            message.error ? reject(Error(JSON.stringify(message.error))) : resolve(message.result);
        }
    }
});
const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    const id = ++sequence;
    const timer = setTimeout(() => { pending.delete(id); reject(Error(`Timeout: ${method}`)); }, method === "Target.createTarget" ? 60000 : 15000);
    pending.set(id, {resolve, reject, timer});
    chrome.stdio[3].write(JSON.stringify({id, method, params, sessionId}) + "\0");
});
try {
    const {targetId} = await send("Target.createTarget", {url: "about:blank"});
    const {sessionId} = await send("Target.attachToTarget", {targetId, flatten: true});
    const page = (method, params) => send(method, params, sessionId);
    const evaluate = async (expression, userGesture=false) => {
        const response = await page("Runtime.evaluate", {expression, userGesture, returnByValue: true, awaitPromise: true});
        if (response.exceptionDetails) throw Error(JSON.stringify(response.exceptionDetails));
        return response.result.value;
    };
    const until = async (expression, attempts = 50) => {
        for (let i = 0; i < attempts; i++) {
            if (await evaluate(expression)) return;
            await new Promise(resolve => setTimeout(resolve, 100));
        }
        throw Error(`UI condition failed: ${expression}\n${await evaluate('document.body.innerText')}\n${JSON.stringify(errors)}`);
    };
    await page("Runtime.enable");
    const screenshot=async name=>writeFile(join(artifacts,name+'.png'),Buffer.from((await page("Page.captureScreenshot")).data,'base64'));
    const checkGitHubLink = async () => assert.ok(await evaluate(`(async()=>{
        const link=document.querySelector('header nav a.github');
        const icon=link.querySelector('img');
        await icon.decode();
        const first=link.parentElement.firstElementChild;
        return link.href==='https://github.com/spetca/flowHDL' && link.textContent.trim()==='GitHub'
            && icon.naturalWidth>0 && icon.offsetWidth===18 && Math.abs(link.offsetTop-first.offsetTop)<3;
    })()`), 'GitHub logo and navigation alignment');
    console.log(artifacts);
    for(const width of [1440,1024,865,768,390,320]){
        await page("Emulation.setDeviceMetricsOverride",{width,height:width===1440?1000:844,deviceScaleFactor:1,mobile:false});
        await page("Emulation.setEmulatedMedia",{features:[{name:"prefers-reduced-motion",value:width===320?"reduce":"no-preference"}]});
        await page("Page.navigate",{url:new URL('../site/index.html',import.meta.url).href+'?width='+width});
        await until("document.readyState==='complete' && !!document.querySelector('#playback-toggle')");
        await evaluate("document.fonts.ready.then(()=>true)");
        assert.ok(await evaluate("[...document.fonts].some(face=>face.family==='Departure' && face.status==='loaded')"));
        const theme=await evaluate("document.documentElement.dataset.captures");
        assert.ok(['dark','light'].includes(theme));
        const media=theme==='light'?'/media/light/':'/media/';
        const clips={hierarchy:'hierarchy',vectors:'vectors',replay:theme==='light'?'waveforms':'replay',
            results:'results',vcd:theme==='light'?'vcd':'waveforms',verilog:'verilog'};
        const frame = "document.querySelector('.pipeline video')";
        const toggle = "document.querySelector('#playback-toggle')";
        assert.ok(await evaluate(`(()=>{
            const platforms=[...document.querySelectorAll('.platform-links a')];
            const story=document.querySelector('.story').getBoundingClientRect();
            const video=document.querySelector('.pipeline').getBoundingClientRect();
            return [...document.querySelectorAll('main>section')].map(el=>el.id).join(' ')===
                'what-is-flow features editor how-it-works timing verify synthesis why-flow start'
                && document.querySelectorAll('.story>p').length===3 && story.bottom<innerHeight
                && platforms.length===3 && platforms.every((a,i)=>{
                    const icon=a.querySelector('img');
                    const heading=document.querySelector('.downloads h3'+a.hash);
                    const logo=heading?.querySelector('img');
                    const os=['Mac','Linux','Windows'][i];
                    return icon?.alt===os && icon.naturalWidth>0 && a.title.includes(os)
                        && a.offsetTop===platforms[0].offsetTop && a.hash==='#download-'+os.toLowerCase()
                        && heading?.textContent===['macOS','Linux','Windows'][i]
                        && logo?.src===icon.src && logo.naturalWidth>0 && logo.alt==='' && logo.checkVisibility();
                })
                && (story.right<=video.left || story.bottom<=video.top)
                && document.querySelector('.actions a[href="#start"]').textContent==='Download'
                && document.querySelector('.actions a[href="#how-it-works"]').textContent==='See how it works'
                && document.querySelector('#how-it-works > p').textContent.startsWith('A .flow file');
        })()`),'Overview and section order');
        assert.ok(await evaluate(`${frame}.src.endsWith('${media}translator.mp4') && ${frame}.poster.endsWith('${media}translator.png')
            && ${frame}.parentElement.href===${frame}.src
            && ${frame}.muted && ${frame}.loop && ${frame}.playsInline`));
        assert.ok(await evaluate(`(async()=>{
            const synthesis=document.querySelector('#synthesis img');
            synthesis.loading="eager";await synthesis.decode();
            return synthesis.src.endsWith('${media}synthesis-path.png') && synthesis.parentElement.href===synthesis.src;
        })()`));
        assert.ok(await evaluate("document.querySelector('.pipeline').getBoundingClientRect().bottom < innerHeight"));
        if (width === 320) {
            assert.equal(await evaluate(`${toggle}.getAttribute('aria-label')`),'Play simulation replay');
            assert.ok(await evaluate(`${frame}.paused && ${frame}.currentTime === 0`));
        } else {
            await until(`${frame}.currentTime > 0 && ${frame}.videoWidth === 1760`);
        }
        await checkGitHubLink();
        if (width === 320) {
            // Account for a 15px scrollbar even on hosts with overlay scrollbars.
            await evaluate("document.querySelector('header').style.maxWidth='274px'");
            await checkGitHubLink();
            await evaluate("document.querySelector('header').style.removeProperty('max-width')");
        }
        await screenshot('page'+width);
        if (width === 1440 || width === 320) {
            if (width === 320) {
                await evaluate(`${toggle}.click()`,true);
                await until(`${frame}.currentTime > 0`);
            }
            await evaluate(`${toggle}.click(); ${frame}.currentTime=4.4`);
            await until(`${frame}.paused && !${frame}.seeking`);
            await screenshot('translator'+width);
            const expanded = "document.querySelector('#replay-view[open] video')";
            await evaluate(`${frame}.parentElement.click()`,true);
            await until(`${expanded}?.readyState >= 2 && !${expanded}.seeking`);
            assert.ok(await evaluate(`${expanded}.controls && ${expanded}.paused && Math.abs(${expanded}.currentTime - 4.4) < 0.1`));
            await evaluate(`${expanded}.currentTime=6`);
            await until(`!${expanded}.seeking`);
            await evaluate("document.querySelector('#replay-view button').click()");
            await until(`${frame}.paused && Math.abs(${frame}.currentTime - 6) < 0.1 && !${expanded}`);
        }
        assert.ok(await evaluate(`(async()=>{
            const tour=document.querySelector('.feature-tour');
            const paragraphs=[...document.querySelectorAll('#why-flow p')];
            const heading=document.querySelector('#why-title').getBoundingClientRect();
            if(!paragraphs.every((p,i)=>{
                const rect=p.getBoundingClientRect();
                const above=i ? paragraphs[i-1].getBoundingClientRect() : heading;
                return rect.left===heading.left && rect.top>=above.bottom;
            }))return false;
            const style=paragraphs.map(p=>getComputedStyle(p));
            if(!style.every(p=>['fontSize','lineHeight','letterSpacing','textWrap','maxWidth'].every(k=>p[k]===style[0][k])))return false;
            const clips=${JSON.stringify(clips)};
            clips.verilog='design';
            tour.scrollIntoView({behavior:'instant'});
            const img=tour.querySelector('img');
            const buttons=tour.querySelectorAll('.feature-picker button');
            const videos=[...tour.querySelectorAll('video')];
            const clipFor=key=>tour.querySelector('[data-recording="'+key+'"] video');
            const mobile=innerWidth<=860;
            const title=tour.querySelector('.feature-current');
            const prev=title.previousElementSibling,next=title.nextElementSibling;
            const allTitles=()=>[...buttons].every(b=>b.offsetHeight>=44 && b.innerText.trim());
            const hasSlide=async (index,asset)=>{
                if(buttons[index].ariaPressed!=='true' || tour.querySelectorAll('[data-feature][aria-pressed="true"]').length!==1)return false;
                const blurb=document.getElementById(buttons[index].getAttribute('aria-describedby'));
                const visible=[...tour.querySelectorAll('.feature-copy p')].filter(p=>p.checkVisibility({visibilityProperty:true}));
                if(mobile && (title.ariaExpanded!=='false' || buttons[0].offsetWidth ||
                    !title.querySelector('.feature-count').textContent.startsWith(buttons[index].closest('.feature-group').querySelector('h3').textContent) ||
                    title.querySelector('.feature-label').textContent!==buttons[index].textContent))return false;
                if(visible.length!==1 || visible[0]!==blurb || !blurb.textContent.trim())return false;
                if(asset==='model' && !blurb.querySelector('a[href="library.html"]'))return false;
                const key=buttons[index].dataset.feature;
                const video=clipFor(key);
                if(!!video!==['model','verilog','custom','agents','vectors','replay','parallel','suite'].includes(key))return false;
                if(videos.some(v=>v!==video && (v.offsetWidth || !v.paused)))return false;
                const media=(video || img).getBoundingClientRect();
                const copy=blurb.getBoundingClientRect();
                if(copy.bottom>media.top || Math.abs(copy.left-media.left)>1)return false;
                if(video){
                    return !img.offsetWidth && video.offsetWidth>0 && new URL(video.src).pathname.endsWith('${media}'+asset+'.mp4')
                        && new URL(video.poster).pathname.endsWith('${media}'+asset+'.png') && video.parentElement.href===video.src
                        && video.muted && video.loop && video.playsInline;
                }
                await img.decode();
                return img.offsetWidth>0 && img.src.endsWith('${media}'+asset+'.png')
                    && img.parentElement.href===img.src && !!img.alt;
            };
            const groups={Design:['model','verilog','custom','agents'],Debug:['vectors','replay'],Verify:['testbench','parallel','suite','vcd']};
            const keys=Object.values(groups).flat();
            const sections=[...tour.querySelectorAll('.feature-group')];
            if(sections.length!==Object.keys(groups).length || !sections.every((section,i)=>{
                const name=Object.keys(groups)[i];
                const items=[...section.querySelectorAll('[data-feature]')].map(b=>b.dataset.feature);
                return section.querySelector('h3').textContent===name && items.join()===groups[name].join();
            }))return false;
            if(buttons.length!==keys.length || !await hasSlide(0,'model'))return false;
            if(![...buttons].every((button,i)=>button.dataset.feature===keys[i]))return false;
            if(mobile){
                if([prev,next].some(b=>b.offsetWidth<44 || b.offsetHeight<44))return false;
                title.click();
                if(title.ariaExpanded!=='true' || !allTitles())return false;
                title.click();
            }else if(title.offsetWidth || !allTitles())return false;
            const list=tour.getBoundingClientRect();
            const frame=clipFor('model').getBoundingClientRect();
            if(!frame.width || frame.top-list.top>=innerHeight)return false;
            for(const [index,key] of keys.entries()){
                if(!mobile)buttons[index].click();
                else if(index)next.click();
                if(!await hasSlide(index,clips[key] || key))return false;
                if(mobile && Math.abs((clipFor(key) || img).getBoundingClientRect().top-frame.top)>1)return false;
            }
            if(mobile){
                next.click();
                if(!await hasSlide(0,'model'))return false;
                prev.click();
                if(!await hasSlide(keys.length-1,clips.vcd))return false;
                title.click();
            }
            const testbench=keys.indexOf('testbench');
            buttons[testbench].click();
            if(!await hasSlide(testbench,'testbench'))return false;
            img.parentElement.click();
            const modal=document.querySelector('dialog[open]');
            if(modal?.querySelector('img').src!==img.src)return false;
            modal.close();
            if(mobile)title.click();
            buttons[keys.length-1].click();
            if(!await hasSlide(keys.length-1,clips.vcd))return false;
            (mobile?title:buttons[keys.length-1]).dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true}));
            if(document.activeElement!==(mobile?title:buttons[0]) || !await hasSlide(0,'model'))return false;
            (mobile?title:buttons[0]).dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowUp',bubbles:true}));
            if(!await hasSlide(keys.length-1,clips.vcd))return false;
            if(mobile)title.click();
            buttons[0].click();
            return await hasSlide(0,'model') && document.querySelector('#step-picker').value==='graph';
        })()`),'Feature list and previews at width '+width);
        const recordings=[
            ['model',16.6,'verilog'],['verilog',12.5,'custom'],['custom',11.7,'agents'],
            ['agents',14.5,'vectors'],['vectors',6.1,'replay'],['replay',13.5,'testbench'],
            ['parallel',9.5,'suite'],['suite',4,'vcd']
        ];
        for(const [key,time,next] of recordings){
            if(key==='parallel')await evaluate("document.querySelector(innerWidth<=860 ? '.feature-mobile button:last-child' : '[data-feature=parallel]').click()");
            const clip = `document.querySelector('[data-recording=${key}] video')`;
            const toggle = `document.querySelector('[data-recording=${key}] button')`;
            if(width===320){
                assert.ok(await evaluate(`${clip}.paused && ${clip}.currentTime===0`));
                await evaluate(`${toggle}.click()`,true);
            }
            await until(`${clip}.currentTime > 0 && ${clip}.videoWidth === ${['vectors','replay'].includes(key)?1600:1760}`);
            await evaluate(`${toggle}.click(); ${clip}.currentTime = ${time}`);
            await until(`${clip}.paused && !${clip}.seeking`);
            await screenshot('feature-'+key+width);
            await evaluate(`${clip}.parentElement.click()`,true);
            const expanded = "document.querySelector('#replay-view[open] video')";
            await until(`${expanded}?.readyState >= 2 && !${expanded}.seeking`);
            assert.ok(await evaluate(`${expanded}.controls && ${expanded}.paused && Math.abs(${expanded}.currentTime - ${time})<0.1`));
            await evaluate("document.querySelector('#replay-view button').click()");
            await until(`!document.querySelector("#replay-view video") && ${clip}.paused`);
            await evaluate(`${toggle}.click()`,true);
            await until(`!${clip}.paused`);
            await evaluate(`document.querySelector(innerWidth<=860 ? '.feature-mobile button:last-child' : '[data-feature=${next}]').click()`);
            assert.ok(await evaluate(`${clip}.paused && !${clip}.offsetWidth`));
        }
        await evaluate("document.querySelector('#how-it-works').scrollIntoView({behavior:'instant'})");
        assert.ok(await evaluate(`[...document.querySelectorAll('.architecture .node')].every(n =>
            n.scrollWidth <= n.clientWidth && n.scrollHeight <= n.clientHeight)`));
        await screenshot('architecture'+width);
        const overflow=await evaluate('document.documentElement.scrollWidth-document.documentElement.clientWidth');
        console.log({width,overflow});
        assert.equal(overflow,0);
        await evaluate("document.documentElement.style.scrollBehavior='auto';document.querySelector('#timing').scrollIntoView()");
        assert.equal(await evaluate("document.querySelectorAll('#timing button').length"),1);
        assert.ok(await evaluate("[...document.querySelectorAll('.circuit span')].every(n=>Math.abs(n.getBoundingClientRect().y+n.offsetHeight/2-document.querySelector('.circuit').getBoundingClientRect().y-document.querySelector('.circuit').clientHeight/2)<3)"));
        await evaluate("document.querySelector('#step').click()");
        assert.equal(await evaluate("[...document.querySelectorAll('.wire strong')].map(b=>b.textContent).join(' ')"),'-0.5+0.25j 0.25+0.5j 0.5+1j');
        await screenshot('timing'+width);
        await evaluate("document.querySelector('#editor').scrollIntoView()");
        assert.ok(await evaluate(`document.querySelector('#editor math annotation[encoding="application/x-tex"]')?.textContent.includes('y[n]')`));
        if(width<=1024)assert.ok(await evaluate("document.querySelector('.port-key').getBoundingClientRect().bottom <= document.querySelector('.lesson figure').getBoundingClientRect().top"));
        assert.equal(await evaluate("document.querySelector('#next-view').getAttribute('aria-label')"),'Next step');
        assert.ok(await evaluate(`(()=>{
            const picker=document.querySelector('#step-picker');
            const ctx=document.createElement('canvas').getContext('2d');
            ctx.font=getComputedStyle(picker).font;
            return [...picker.options].every(o=>ctx.measureText(o.text).width+22<=picker.clientWidth);
        })()`),'Walkthrough label fits at width '+width);
        await screenshot('quick-start'+width);
        assert.equal(await evaluate("document.querySelector('#step-picker').length"),11);
        assert.equal(await evaluate("document.querySelector('#step-picker').children.length"),11);
        assert.ok(await evaluate(`(async()=>{
            const clips=${JSON.stringify(clips)};
            const picker=document.querySelector('#step-picker');
            const back=document.querySelector('#previous-view'),next=document.querySelector('#next-view');
            if(!back.disabled)return false;
            for(const option of picker.options){
                if(picker.value!==option.value)return false;
                const img=document.querySelector('#shot img');
                await img.decode();
                if(document.querySelector('#testbench-example').hidden !== (picker.value!=='testbench'))return false;
                const asset=clips[picker.value] || picker.value;
                if(!img.src.endsWith('${media}'+asset+'.png') || img.parentElement.href!==img.src || !document.querySelector('.tests').textContent)return false;
                const marked=el=>getComputedStyle(el,'::before').outlineStyle==='solid';
                if(marked(img.parentElement)!==(picker.value==='testbench'))return false;
                if(picker.value==='testbench'){
                    img.parentElement.click();
                    await document.querySelector('dialog img').decode();
                    if(!marked(document.querySelector('.expanded')))return false;
                    document.querySelector('dialog').close();
                }
                next.click();
            }
            if(!next.disabled)return false;
            for(let i=1;i<picker.length;i++)back.click();
            return picker.value==='graph';
        })()`));
        if(width===1440){
            await evaluate("document.querySelector('#step-picker').value='testbench';document.querySelector('#step-picker').dispatchEvent(new Event('change'));document.querySelector('#shot img').decode()");
            await screenshot('testbench'+width);
        }
        assert.deepEqual(await evaluate("Array.from(document.querySelectorAll('.actions a'),a=>a.hash)"),['#start','#how-it-works']);
        await evaluate("document.documentElement.style.scrollBehavior='auto';document.querySelector('#editor').scrollIntoView()");
        await evaluate("Promise.all([...document.querySelectorAll('img[src]')].map(img=>{img.loading='eager';return img.decode()}))");
        for(const [key,asset] of Object.entries(clips)){
            await evaluate(`document.querySelector('#step-picker').value='${key}';document.querySelector('#step-picker').dispatchEvent(new Event('change'))`);
            await until(`document.querySelector('#walkthrough').readyState>=2`);
            assert.ok(await evaluate(`(()=>{
                const v=document.querySelector('#walkthrough');
                return v.src.endsWith('${media}${asset}.mp4') && v.poster.endsWith('${media}${asset}.png') &&
                    v.videoWidth===1600 && v.videoHeight===900 &&
                    v.muted && v.controls && v.loop && !v.hidden && document.querySelector('#shot').hidden;
            })()`));
            if(width===320)assert.ok(await evaluate("document.querySelector('#walkthrough').paused"));
            else await until("document.querySelector('#walkthrough').currentTime>0");
            if(key==='replay'||key==='vcd')await screenshot(key+width);
        }
        await screenshot('tour'+width);
        await evaluate("document.querySelector('#step-picker').value='graph';document.querySelector('#step-picker').dispatchEvent(new Event('change'))");
        assert.ok(await evaluate("document.querySelector('#walkthrough').paused && !document.querySelector('#shot').hidden"));
        await evaluate("document.querySelector('#shot').click()");
        assert.equal(await evaluate("document.querySelector('dialog').open"),true);
        await evaluate("document.querySelector('dialog button').click();document.querySelector('#verify').scrollIntoView()");
        await evaluate("document.querySelector('#clock').value=42;document.querySelector('#clock').dispatchEvent(new Event('input'))");
        assert.equal(await evaluate("document.querySelector('#tick').textContent"),'42 / 256');
        assert.equal(await evaluate("document.querySelectorAll('#verify [data-trace]').length"),2);
        assert.ok(await evaluate(`['model','verilator'].every(id =>
            document.getElementById(id).textContent===document.querySelector('#model').textContent &&
            document.querySelector('[data-series='+id+']').querySelectorAll('use').length===256 &&
            traces[id].every((sample,i)=>sample===traces.model[i]))`));
        assert.ok(await evaluate(`[...document.querySelectorAll('[data-trace]')].every(button=>{
            const layer=document.querySelector('[data-series='+button.dataset.trace+']');
            button.click();
            const hidden=button.ariaPressed==='false' && layer.style.display==='none';
            button.click();
            return hidden && button.ariaPressed==='true' && layer.style.display!=='none';
        })`));
        assert.equal(await evaluate("document.documentElement.scrollWidth-document.documentElement.clientWidth"),0);
        await evaluate("document.querySelector('#verify').scrollIntoView()");
        if(width<=1024)assert.ok(await evaluate("document.querySelector('#verify>p').offsetWidth > document.querySelector('#verify').offsetWidth * .65"));
        if(width<=1024)assert.ok(await evaluate("['.start','.lesson'].every(s=>document.querySelector(s).firstElementChild.offsetWidth >= document.querySelector(s).offsetWidth-1)"));
        await screenshot('verify'+width);
        await evaluate("document.querySelector('#start').scrollIntoView({behavior:'instant'})");
        assert.ok(await evaluate(`(()=>{
            const downloads=[...document.querySelectorAll('#start [data-installer]')];
            return downloads.length===5 && downloads.every(a=>a.checkVisibility()) &&
                !document.querySelector('.source-build').open && !document.querySelector('.install-steps').checkVisibility();
        })()`),'Show all installers and collapse source instructions');
        await screenshot('downloads'+width);
        await evaluate("document.querySelector('.source-build summary').click()");
        assert.equal(await evaluate("document.querySelectorAll('#start ol > li').length"),3);
        await evaluate("Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:text=>{window.copied=text}}});true");
        for(const os of ['mac','win','linux']){
            assert.ok(await evaluate(`(() => {
                const button = document.querySelector('[data-platform="${os}"]');
                button.click();
                const commands = [...document.querySelectorAll('#start pre:not([hidden])')];
                const copied = [...document.querySelectorAll('.platforms button')].every((copy,i)=>{
                    window.copied = '';
                    copy.click();
                    return window.copied === commands[i].textContent;
                });
                return copied && button.ariaPressed==='true' && button.offsetHeight>=44 && commands.length===3
                    && commands.every(p=>p.dataset.os.split(' ').includes('${os}'))
                    && commands[2].innerText.endsWith('npm start')
                    && document.documentElement.scrollWidth===document.documentElement.clientWidth;
            })()`));
            await screenshot('start-'+os+width);
        }

        await evaluate("document.querySelector('a[href=\"library.html\"]').click()");
        await until("document.readyState==='complete' && document.querySelector('output')?.textContent==='70 entries'");
        await checkGitHubLink();
        assert.equal(await evaluate("document.querySelectorAll('[data-kind=Blocks] details').length"),35);
        assert.equal(await evaluate("document.querySelectorAll('[data-kind=Modules] details').length"),35);
        assert.ok(await evaluate("!document.querySelector('#ground,#mux2,#multiportSwitch,#bcd_converter,#booth_multiplier,#csd_multiplier,#carry_save_adder,#reciprocal_newton')"));
        assert.equal(await evaluate("document.querySelector('#multiplier summary span').textContent"),'Multiplies two real or complex signals.');
        assert.equal(await evaluate("document.querySelectorAll('details .usage p').length"),0);
        assert.equal(await evaluate("document.querySelector('#dualRAM dd').textContent"),'wr_addr, din, read_addr, wr_en');
        assert.ok(await evaluate("document.querySelector('#muxN summary').textContent.includes('Multiplexer')"));
        await evaluate("document.querySelector('details#inPort summary').click()");
        assert.equal(await evaluate("document.documentElement.scrollWidth-document.documentElement.clientWidth"),0);
        await screenshot('library'+width);
        await evaluate("document.querySelector('.tabs button:last-child').click()");
        assert.equal(await evaluate("document.querySelector('output').textContent"),'35 entries');
        await evaluate("document.querySelector('input').value='fft 64';document.querySelector('input').dispatchEvent(new Event('input'))");
        assert.equal(await evaluate("document.querySelector('output').textContent"),'2 entries');
        assert.ok(await evaluate("['fft_64','fft64_stream'].every(id=>!document.getElementById(id).hidden)"));
        await evaluate("location.hash='delay'");
        await until("document.querySelector('#delay').open && !document.querySelector('#delay').hidden");
        await evaluate("document.querySelector('#delay a').click()");
        await until("document.querySelector('article.flow-ref')?.id==='delay'");
        assert.equal(await evaluate("document.querySelectorAll('article.flow-ref').length"),1);
        assert.equal(await evaluate("document.querySelector('link[rel=canonical]').href"), 'https://flowhdl.org/docs/delay');
        assert.ok(await evaluate("document.querySelector('#delay').offsetHeight>0"));
        // Old bookmarks and the desktop help dialog still use the combined reference.
        await page("Page.navigate",{url:new URL('../site/reference.html#delay',import.meta.url).href});
        await until("document.querySelector('article:target')?.id==='delay'");
        assert.equal(await evaluate("document.querySelectorAll('article.flow-ref').length"),70);
        await evaluate("location.hash='subtractor'");
        await until("document.querySelector('article:target')?.id==='subtractor'");
        assert.ok(await evaluate(`(() => {
            const picture = document.querySelector('#subtractor .block-preview .block-picture');
            const inputs = picture.querySelectorAll('.pin-in');
            const output = picture.querySelector('.pin-out');
            return getComputedStyle(picture).display === 'block' &&
                inputs[0].getBoundingClientRect().bottom <= inputs[1].getBoundingClientRect().top &&
                inputs[0].getBoundingClientRect().right <= output.getBoundingClientRect().left &&
                getComputedStyle(output, '::before').height === '2px';
        })()`), 'Subtractor diagram lost its port layout at width ' + width);
        await screenshot('subtractor-' + width);
        await evaluate("location.hash='fft_64'");
        await until("document.querySelector('article:target')?.id==='fft_64'");
        assert.equal(await evaluate("document.querySelectorAll('#fft_64 .ref-port').length"),9);
        assert.equal(await evaluate("document.querySelectorAll('#fft_64 details:not(.ref-source)').length"),10);
        await evaluate("document.querySelector('#fft_64 .ref-source summary').click()");
        await until("document.querySelector('#fft_64 pre')?.innerText.includes('sim.simulate')");
        assert.equal(await evaluate("document.documentElement.scrollWidth-document.documentElement.clientWidth"),0);
        await evaluate("location.hash='rollover_counter'");
        await until("document.querySelector('article:target')?.innerText.includes('ten enabled clocks')");
        assert.equal(await evaluate("document.documentElement.scrollWidth-document.documentElement.clientWidth"),0);
        await evaluate("document.querySelector('article:target .ref-equation').scrollIntoView({behavior:'instant'})");
        await screenshot('rollover-'+width);
        await evaluate("location.hash='difi_core'");
        await until("document.querySelector('article:target')?.innerText.includes('signed_loopback')");
        assert.equal(await evaluate("document.documentElement.scrollWidth-document.documentElement.clientWidth"),0);
        await screenshot('difi-docs'+width);
        assert.ok(await evaluate("document.querySelector('article:target').innerText.includes('F001002F')"));
        await evaluate("document.querySelector('article:target .word-map').scrollIntoView({behavior:'instant'})");
        await screenshot('difi-packet-'+width);
        await evaluate("document.querySelector('article:target').scrollIntoView()");
        await evaluate("document.querySelector('article:target .block-preview').click()");
        await until("document.querySelector(':popover-open')?.innerText.includes('tx_information_class')");
        assert.ok(await evaluate(`(() => {
            const panel=document.querySelector(':popover-open');
            return panel.scrollWidth <= panel.clientWidth+1 &&
                panel.querySelectorAll('.pin').length===49;
        })()`));
        await evaluate("document.querySelector(':popover-open button').click()");
        // Measure the hidden articles too, including the widest equations on phones.
        assert.deepEqual(await evaluate(`(async () => {
            const style=document.createElement('style');
            style.textContent='article:not(:target){display:block}';
            document.head.append(style);
            try {
                const equations=[...document.querySelectorAll('.ref-equation')];
                if (!equations.length) return ['Missing equations'];
                document.body.getBoundingClientRect();
                await document.fonts.ready;
                return equations.filter(el => !el.querySelector('math') || el.querySelector('merror') ||
                    el.scrollWidth>el.clientWidth+1).map(el => el.closest('article').id);
            } finally {style.remove()}
        })()`), [], 'Equation rendering at width '+width);
    }
    assert.deepEqual(errors,[]);
} finally {chrome.kill();}
