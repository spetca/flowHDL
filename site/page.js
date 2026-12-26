const $=selector=>document.querySelector(selector);
// Keep the original dark assets at their published URLs.
const lightCaptures=document.documentElement.dataset.captures==='light';
const captures=lightCaptures?'media/light/':'media/';
const replay=$('.pipeline video');
if(lightCaptures) replay.setAttribute('aria-label','Step through the frequency translator, then click an earlier clock in the waveform to inspect the recorded values on the graph.');
replay.poster=captures+'translator.png';
replay.src=replay.parentElement.href=captures+'translator.mp4';
initReplay($('.pipeline'), 'simulation replay');
const synthesisImage=$('#synthesis img');
synthesisImage.src=synthesisImage.parentElement.href=captures+'synthesis-path.png';

const descriptions={
    graph:'Flowgraph · Frequency translator',
    hierarchy:'Inside the NCO module, with the path from frequency_translator to nco above the circuit',
    vectors:'Vectors · Single-clock stepping with complex inputs',
    replay:'Vector replay · Select an earlier clock below the graph and return to live simulation',
    signals:'Signals · Captured values at clock 27',
    vcd:'VCD viewer · Inspect the frequency translator’s signals in Surfer',
    synthesis:'FPGA resource estimates and ECP5 reference timing beside the frequency translator',
    testbench:'Python testbench with the inputs dictionary highlighted on lines 17 to 21',
    results:'Results · Six frequency translator tests and their latest runs',
    plots:'Plots · Input and output signals',
    verilog:'Verilog · Mixer block and generated RTL',
    model:'Starting with a blank graph, connect an input port to the IIR average module and wire its output to an output port.',
    design:'Generate HDL opens the Verilog file. Show HDL places it beside the graph. Selecting the mixer highlights its Verilog.',
    custom:'Import smoother.flow into a new project. Drag the smoother module from Custom onto the graph and open it to see the filter inside.',
    suite:'A phase test expects 45° and measures 22.5°. Correcting the phase word in Python and rerunning the test brings all four tests to a pass. The sweep shows all 36 cases.',
    agents:'Claude adds a one-clock delay after the mixer. After the graph reloads, flow test checks all 36 cases against the generated Verilog in Icarus.',
    parallel:'Choose four workers and click Run all. The queue drains as the tests finish, then the results show all 36 cases in the sweep.'
};
const features={
    "graph": "In the image below, we’ve placed a numerically controlled oscillator (NCO) on the flowgraph. Two input ports, `tuning` and `phase_offset`, control the NCO. A complex multiplier combines the signal at input `x` with the NCO output and sends the product to output port `y`.",
    "hierarchy": "Flow supports hierarchical design, so a single module can contain its own flowgraph. Double-click `nco` to see how the oscillator is built.",
    "vectors": "The Vectors pane lets you drive each input with a sequence of numbers. It’s a quick way to sanity-check your design without writing a testbench.",
    "replay": "The waveform viewer in Vectors lets you step backward and forward through a recording. As you move between clocks, the values on the wires update to match.",
    "testbench": "Every flowgraph uses the same Python interface. Pass `sim.simulate()` a dictionary that maps each input port to a sequence of samples, one per clock. The function returns the output samples by port name.\nHere, `x_raw` drives `x` while `tuning` and `phase_offset` stay fixed for the duration of the tone. We store the result in `run` and read the translated signal from `run[\"y\"]`.",
    "results": "The Results tab lets you simulate your design or co-simulate the generated Verilog against your model. Flow uses your machine’s CPU cores and RAM to determine how many tests can run in parallel. You can set your own limits in Settings under Parallel tests.",
    "plots": "Your Python testbench can plot signals directly in Flow. Here, you can compare the input and output tones to see how far the frequency shifted.",
    "signals": "In Signals, you can inspect the values your testbench recorded at each clock. Select a clock and choose Show on graph to see those values on the wires.",
    "vcd": "In Results, you can open your testbench’s `.vcd` file in the optional Surfer viewer. Click a point on the waveform to compare signals at that instant.",
    "verilog": "Show HDL links each block on the graph to the Verilog it generates. Select `mixer` to highlight its code, or click the code to find the block.",
    "synthesis": "The Synthesis tab lets you estimate FPGA resource usage and check timing. Under Resources by module, you can see how much logic the `nco` module uses."
};
const picker=$('#step-picker');
const back=$('#previous-view'), next=$('#next-view');
const walkthrough=$('#walkthrough');
const reducedMotion=matchMedia('(prefers-reduced-motion: reduce)');
reducedMotion.addEventListener('change',()=>{if(reducedMotion.matches)walkthrough.pause()});
walkthrough.onerror=()=>{
    if(!walkthrough.hasAttribute('src'))return;
    walkthrough.hidden=true;
    $('#shot').hidden=false;
};
function captureAsset(key){
    // The original waveforms clip shows vector replay in light mode and Surfer in dark mode.
    const option=picker.querySelector('option[value="'+key+'"]');
    return option?.dataset[lightCaptures?'light':'dark'] || key;
}
function view(key){
    picker.value=key;
    back.disabled=picker.selectedIndex===0;
    next.disabled=picker.selectedIndex===picker.length-1;
    $('.translator-math').hidden=key!=='graph';
    $('#testbench-example').hidden=key!=='testbench';
    const option=picker.selectedOptions[0];
    const asset=captureAsset(key);
    const image=$('#shot img');
    image.src=$('#shot').href=captures+asset+'.png';
    image.alt=descriptions[key];
    const clip=option.hasAttribute('data-clip');
    walkthrough.pause();
    walkthrough.hidden=!clip;
    $('#shot').hidden=!!clip;
    if(clip){
        walkthrough.setAttribute('aria-label',descriptions[key]);
        walkthrough.poster=image.src;
        walkthrough.src=captures+asset+'.mp4';
        if(!reducedMotion.matches)walkthrough.play().catch(()=>{});
    }else if(walkthrough.hasAttribute('src')){
        walkthrough.removeAttribute('src');
        walkthrough.load();
    }
    $('.tests').replaceChildren(...features[key].split('\n').map(text=>{
        const paragraph=document.createElement('p');
        paragraph.append(...text.split('`').map((part,i)=>{
            if(i%2===0)return part;
            const code=document.createElement('code');
            code.textContent=part;
            return code;
        }));
        return paragraph;
    }));
}
picker.onchange=()=>view(picker.value);
back.onclick=()=>view(picker.options[picker.selectedIndex-1].value);
next.onclick=()=>view(picker.options[picker.selectedIndex+1].value);
view(picker.value);
$('#show-results').onclick=()=>view('results');
function initFeatureTour(){
    const tour=$('.feature-tour');
    const buttons=[...tour.querySelectorAll('[data-feature]')];
    const link=tour.querySelector('.feature-preview > .zoom');
    const template=tour.querySelector('#feature-recording');
    const recordings=new Map();
    for(const button of buttons){
        const {feature,clip}=button.dataset;
        if(!clip)continue;
        const panel=template.content.firstElementChild.cloneNode(true);
        panel.dataset.recording=feature;
        const video=panel.querySelector('video');
        // The feature tour includes generation. Quick Start focuses on tracing Verilog.
        const key=feature==='verilog'?'design':feature;
        const asset=captures+captureAsset(key);
        const version=feature==='agents'?'?v=3':'';
        video.setAttribute('aria-label',descriptions[key]);
        video.parentElement.setAttribute('aria-label','Expand '+clip);
        template.before(panel);
        const update=initReplay(panel,clip);
        recordings.set(feature,visible=>{
            panel.hidden=!visible;
            if(visible && !video.hasAttribute('src')){
                video.poster=asset+'.png'+version;
                video.src=video.parentElement.href=asset+'.mp4'+version;
            }
            update();
        });
    }
    const image=link.querySelector('img');
    const mobile=tour.querySelector('.feature-mobile');
    const picker=mobile.querySelector('.feature-current');
    const captions=buttons.map(button=>document.getElementById(button.getAttribute('aria-describedby')));
    let current=0;
    function closeList(){
        if(picker.getAttribute('aria-expanded')==='true'){
            picker.setAttribute('aria-expanded',false);
            if(picker.offsetWidth)picker.focus({preventScroll:true});
        }
    }
    picker.onclick=()=>picker.setAttribute('aria-expanded',picker.getAttribute('aria-expanded')!=='true');
    mobile.firstElementChild.onclick=()=>show(current-1);
    mobile.lastElementChild.onclick=()=>show(current+1);
    buttons.forEach((button,index)=>button.onclick=()=>show(index));
    function show(index){
        current=(index+buttons.length)%buttons.length;
        buttons.forEach((button,i)=>{
            button.setAttribute('aria-pressed',i===current);
            captions[i].setAttribute('aria-hidden',i!==current);
        });
        const group=buttons[current].closest('.feature-group').querySelector('h3').textContent;
        picker.querySelector('.feature-count').textContent=group+' · '+(current+1)+' / '+buttons.length;
        picker.querySelector('.feature-label').textContent=buttons[current].textContent;
        closeList();
        const key=buttons[current].dataset.feature;
        link.hidden=recordings.has(key);
        for(const [feature,display] of recordings)display(feature===key);
        if(!link.hidden){
            image.alt=descriptions[key];
            image.src=link.href=captures+captureAsset(key)+'.png';
        }
    }
    tour.onkeydown=event=>{
        if(event.altKey || event.ctrlKey || event.metaKey)return;
        const keys={ArrowUp:-1,ArrowLeft:-1,ArrowDown:1,ArrowRight:1};
        if(event.key==='Escape')return closeList();
        const index=buttons.indexOf(event.target);
        if(index<0 && event.target!==picker)return;
        const from=index<0?current:index;
        if(event.key==='Home')show(0);
        else if(event.key==='End')show(buttons.length-1);
        else if(Object.hasOwn(keys,event.key))show(from+keys[event.key]);
        else return;
        event.preventDefault();
        if(index>=0 && !picker.offsetWidth)buttons[current].focus();
    };
    let start;
    tour.ontouchstart=event=>{
        start=event.touches.length===1 && event.target.closest('.zoom') ? event.touches[0] : null;
    };
    tour.addEventListener('touchend',event=>{
        if(!start)return;
        const end=event.changedTouches[0];
        const dx=end.clientX-start.clientX, dy=end.clientY-start.clientY;
        start=null;
        if(Math.abs(dx)<40 || Math.abs(dx)<=Math.abs(dy))return;
        event.preventDefault();
        show(current+(dx<0?1:-1));
    },{passive:false});
    show(0);
    mobile.hidden=false;
}
initFeatureTour();

const dialog=$('dialog'),photo=$('dialog img');
for(const link of document.querySelectorAll('.zoom:has(img)'))link.onclick=e=>{
    e.preventDefault();
    photo.src=link.href;photo.alt=link.firstElementChild.alt;
    photo.classList.remove('full');
    dialog.showModal();
};
photo.onclick=()=>photo.classList.toggle('full');
dialog.onclick=e=>{if(e.target!==photo)dialog.close()};
const osButtons = document.querySelectorAll('#install-os button');
const platform = navigator.userAgentData?.platform || navigator.platform;
function showInstallSteps(os) {
    for (const button of osButtons) button.setAttribute('aria-pressed', button.dataset.platform === os);
    for (const item of document.querySelectorAll('#start [data-os]')) {
        item.hidden = !item.dataset.os.split(' ').includes(os);
    }
    for (const button of document.querySelectorAll('.platforms button')) button.textContent = 'Copy';
}
for (const button of osButtons) button.onclick = () => showInstallSteps(button.dataset.platform);
showInstallSteps(/^Win/i.test(platform) ? 'win' : /Linux/i.test(platform) ? 'linux' : 'mac');

for (const button of document.querySelectorAll('.platforms button')) {
    const heading = button.closest('li').querySelector('h3').textContent;
    button.setAttribute('aria-label', 'Copy commands for ' + heading);
    let timer;
    button.onclick = async () => {
        const commands = button.parentElement.querySelector('pre:not([hidden])');
        try {
            await navigator.clipboard.writeText(commands.textContent);
            button.textContent = 'Copied';
        } catch {
            window.getSelection().selectAllChildren(commands);
            button.textContent = 'Selected';
        }
        clearTimeout(timer);
        timer = setTimeout(() => button.textContent = 'Copy', 1700);
    };
}

// Keep each simulator's recorded samples independent, including any mismatches.
const scope=$('#scope'), clock=$('#clock');
const samples=traces.model.length;
const markers={model:'ring',verilator:'star'};
clock.max=samples;
function svg(parent,tag,attrs){
    const node=document.createElementNS(scope.namespaceURI,tag);
    for(const [name,value] of Object.entries(attrs))node.setAttribute(name,value);
    parent.append(node);
    return node;
}
const left=48,topMargin=14;
let step;
function inspectClock(){
    const i=clock.valueAsNumber-1;
    $('#tick').textContent=clock.value+' / '+samples;
    for(const name of Object.keys(markers))$('#'+name).textContent=traces[name][i];
    for(const attr of ['x1','x2'])$('#cursor').setAttribute(attr,left+i*step);
}
function draw(){
    const width=scope.clientWidth, bottom=scope.clientHeight-34;
    step=(width-left-16)/(samples-1);
    const x=i=>left+i*step;
    const y=v=>topMargin+(bottom-topMargin)*(0.5-v/1.2e9);
    const axes=$('#axes'),layers=$('#layers');
    axes.replaceChildren();
    layers.replaceChildren();
    for(const m of [-500,-250,0,250,500]){
        const row=y(m*1e6);
        svg(axes,'line',{x1:left,x2:width-16,y1:row,y2:row,stroke:m?'#dedcd6':'#aaa9a5'});
        svg(axes,'text',{x:left-7,y:row+4,'text-anchor':'end'}).textContent=m?m+'M':'0';
    }
    for(const tick of (width<580?[1,64,128,192,256]:[1,32,64,96,128,160,192,224,256])){
        const col=x(tick-1);
        svg(axes,'line',{x1:col,x2:col,y1:topMargin,y2:bottom,stroke:'#dedcd6'});
        svg(axes,'text',{x:col,y:bottom+18,'text-anchor':'middle'}).textContent=tick;
    }
    for(const button of document.querySelectorAll('[data-trace]')){
        const name=button.dataset.trace;
        const layer=svg(layers,'g',{'data-series':name});
        const values=traces[name];
        svg(layer,'polyline',{points:values.map((v,i)=>x(i)+','+y(v)).join(' '),
            fill:'none',stroke:'currentColor','stroke-width':name==='model'?1.5:1,
            'stroke-dasharray':{model:'none',verilator:'1 5'}[name]});
        const scale=Math.min(1,Math.max(.38,width/1080));
        values.forEach((v,i)=>svg(layer,'use',{href:'#'+markers[name],transform:'translate('+x(i)+' '+y(v)+') scale('+scale+')'}));
        const show=visible=>{
            button.setAttribute('aria-pressed',visible);
            layer.style.display=visible?'':'none';
        };
        show(button.ariaPressed==='true');
        button.onclick=()=>show(button.ariaPressed!=='true');
    }
    $('#cursor').setAttribute('y1',topMargin);
    $('#cursor').setAttribute('y2',bottom);
    inspectClock();
}
scope.onpointermove=scope.onpointerdown=event=>{
    clock.value=Math.round((event.clientX-scope.getBoundingClientRect().left-left)/step)+1;
    inspectClock();
};
clock.oninput=inspectClock;
new ResizeObserver(draw).observe(scope);
draw();

// Versioned installer names change with each release. Keep the HTML fallback usable offline.
async function linkInstallers() {
    const response = await fetch('https://api.github.com/repos/spetca/flowHDL/releases/latest', {
        referrerPolicy:'no-referrer', credentials:'omit'
    });
    if (!response.ok) return;
    const {tag_name:tag, assets} = await response.json();
    if (!/^v[0-9]+[.][0-9]+[.][0-9]+$/.test(tag)) return;
    for (const link of document.querySelectorAll('[data-installer]')) {
        const name = 'FlowHDL-'+tag.slice(1)+'-'+link.dataset.installer;
        if (assets.some(asset=>asset.name===name && asset.state==='uploaded')) {
            link.href = 'https://github.com/spetca/flowHDL/releases/download/'+tag+'/'+name;
        }
    }
}
linkInstallers().catch(()=>{}); // GitHub rate limits or offline previews leave the release links intact.
