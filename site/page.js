const $=selector=>document.querySelector(selector);
const descriptions={
    graph:'Flowgraph · Frequency translator',
    hierarchy:'Inside the NCO module, with the path from frequency_translator to nco above the circuit',
    vectors:'Vectors · Single-clock stepping with complex inputs',
    signals:'Signals · Captured values at clock 27',
    waveforms:'Waveforms · VCD timing diagram in Surfer',
    synthesis:'Synthesis · FPGA resource utilization',
    testbench:'Testbench · Python stimulus and phase checks',
    results:'Results · Six frequency translator tests and their latest runs',
    plots:'Plots · Input and output signals',
    verilog:'Verilog · Mixer block and generated RTL'
};
const features={
    hierarchy:'Select the oscillator and press `Ctrl+M` to open its flowgraph. Click `frequency_translator` above the circuit to return to the parent graph.',
    graph:'The Flowgraph lets you design hierarchical digital circuits visually. Connect fundamental building blocks to make a circuit, then use that circuit as a module in a larger design. You can step through the graph one clock at a time to inspect signal values. Flow saves each graph as plain JSON in a `.flow` file, so AI agents can edit the design and you can review their changes in Git.',
    vectors:'Click Step 1 clock to advance through the input vector. Sample shows the input with the previous register values. After edge shows what the registers captured on that same clock.',
    testbench:'The Testbench tab lets you write and manage Python tests. Each key in `inputs` names a port on the graph. Here `x` carries a complex tone starting at 30°. The oscillator reads a −62.5 kHz shift from `tuning` and a 45° starting phase from `phase_offset`. Both settings are 32-bit words held constant for 256 clocks. The first sample in `run["y"]` should have a phase of 75°.',
    results:'Choose Run all with co-simulation to run all six tests against the model and exported Verilog. Open a row to inspect the measured phase and frequency. Matched · Current means the comparison still applies to this design and test.',
    plots:'Plot input and output samples together. Use Python to compare a signal with a reference or inspect its frequency spectrum.',
    signals:'Search captured signals and pick a clock to inspect exact values. Show that clock on the graph without rerunning the test.',
    waveforms:'Zoom in on the waveform and click a point on `y_re`. The red cursor marks the selected time. Read the hexadecimal signal values beside the signal names, then click another clock to compare.',
    verilog:'Click Show HDL to open the generated Verilog beside the graph. Select the mixer to highlight its assignments, then click the oscillator instance in the code to locate it on the graph.',
    synthesis:'Flow uses Yosys to estimate how much of a Xilinx 7-series FPGA your design will use. The report breaks down logic usage by LUTs and registers. It also shows memory and DSP counts.'
};
const tabs=[...document.querySelectorAll('[data-view]')];
const walkthrough=$('#walkthrough');
const reducedMotion=matchMedia('(prefers-reduced-motion: reduce)');
reducedMotion.addEventListener('change',()=>{if(reducedMotion.matches)walkthrough.pause()});
walkthrough.onerror=()=>{
    if(!walkthrough.hasAttribute('src'))return;
    walkthrough.hidden=true;
    $('#shot').hidden=false;
};
function view(button){
    const key=button.dataset.view;
    $('#testbench-example').hidden=key!=='testbench';
    tabs.forEach(b=>b.setAttribute('aria-pressed',b===button));
    const image=$('#shot img');
    image.src=$('#shot').href='media/'+key+'.png';
    image.alt=descriptions[key];
    const clip=button.dataset.clip;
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
    $('.tests').replaceChildren(...features[key].split('`').map((part,i)=>{
        if(i%2===0) return part;
        const code=document.createElement('code');
        code.textContent=part;
        return code;
    }));
}
tabs.forEach(button=>button.onclick=()=>view(button));
view(tabs[0]);
$('#show-results').onclick=()=>view($('[data-view="results"]'));
const player=$('#demo');
$('a[href="#demo"]').onclick=event=>{
    event.preventDefault();
    player.showModal();
    $('#demo video').play().catch(()=>{});
};
player.onclose=()=>$('#demo video').pause();
player.onclick=event=>{if(event.target!==$('#demo video'))player.close()};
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
