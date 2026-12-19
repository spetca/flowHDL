const $=selector=>document.querySelector(selector);
const descriptions={
    graph:'Flowgraph · Frequency translator',
    hierarchy:'Inside the NCO module, with the path from frequency_translator to nco above the circuit',
    vectors:'Vectors · Single-clock stepping with complex inputs',
    signals:'Signals · Captured values at clock 27',
    waveforms:'Waveforms · VCD timing diagram in Surfer',
    synthesis:'Synthesis · FPGA resource utilization',
    testbench:'Python testbench with the inputs dictionary and sim.simulate call highlighted on lines 17 to 22',
    results:'Results · Six frequency translator tests and their latest runs',
    plots:'Plots · Input and output signals',
    verilog:'Verilog · Mixer block and generated RTL'
};
const features={
    "graph": "The signal comes in at `x`. To shift its frequency, we multiply it by a second tone from a numerically controlled oscillator (NCO). The product goes to `y`. The `tuning` and `phase_offset` inputs set the oscillator’s frequency and starting phase.",
    "hierarchy": "The oscillator looks like a single block here. Select `nco` and press Ctrl+M to open the flowgraph inside it. You can use that entire graph as a module in another circuit.",
    "vectors": "To try a few samples before writing a testbench, enter them in Vectors under `x`. Click Step 1 clock to see what’s on each wire.",
    "testbench": "Each key in the inputs dictionary names a port on the graph. Here, `\"x\": x_raw` sends one sample to `x` per clock. We hold the oscillator settings steady and read the result from `run[\"y\"]`.",
    "results": "Choose Run all with co-simulation. Each test gets a row in Results. The RTL column tells you whether the Verilog and the model agreed on every clock.",
    "plots": "Compare the two traces in Plots. Over the same number of clocks, the output goes through half as many cycles as the input.",
    "signals": "Pick a clock in Signals and click Show on graph. You can step back and forth through the recording to find where a value first went wrong.",
    "waveforms": "Click anywhere on a waveform to read all the displayed signals at that instant. The viewer opens right in Flow.",
    "verilog": "Click Show HDL and select `mixer` to see which lines of Verilog implement the multiplier. You can also click a linked line to find its block on the graph.",
    "synthesis": "Click Run Synthesis to see which FPGA resources the frequency translator uses."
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
function view(key){
    picker.value=key;
    back.disabled=picker.selectedIndex===0;
    next.disabled=picker.selectedIndex===picker.length-1;
    $('.translator-math').hidden=key!=='graph';
    $('#testbench-example').hidden=key!=='testbench';
    const image=$('#shot img');
    image.src=$('#shot').href='media/'+key+'.png';
    image.alt=descriptions[key];
    const clip=picker.selectedOptions[0].dataset.clip;
    walkthrough.pause();
    walkthrough.hidden=!clip;
    $('#shot').hidden=!!clip;
    if(clip){
        walkthrough.setAttribute('aria-label',descriptions[key]);
        walkthrough.poster=image.src;
        walkthrough.src=clip;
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
const dialog=$('dialog'),photo=$('dialog img');
for(const link of document.querySelectorAll('.zoom'))link.onclick=e=>{
    e.preventDefault();
    photo.src=link.href;photo.alt=link.firstElementChild.alt;
    photo.classList.remove('full');
    dialog.showModal();
};
photo.onclick=()=>photo.classList.toggle('full');
dialog.onclick=e=>{if(e.target!==photo)dialog.close()};
$('#copy').onclick=async()=>{
    try{await navigator.clipboard.writeText($('#commands').textContent);$('#copy').textContent='Copied ✓'}
    catch{window.getSelection().selectAllChildren($('#commands'));$('#copy').textContent='Selected'}
    setTimeout(()=>$('#copy').textContent='Copy command',1700);
};

// Keep each simulator's recorded samples independent, including any mismatches.
const scope=$('#scope'), clock=$('#clock');
const samples=traces.model.length;
const markers={model:'ring',icarus:'cross',verilator:'star'};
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
            'stroke-dasharray':{model:'none',icarus:'5 4',verilator:'1 5'}[name]});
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
