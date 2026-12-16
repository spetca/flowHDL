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
    "graph": "In Flowgraph, you can model a DSP circuit at a high level by connecting fundamental building blocks to hierarchical modules like the NCO. Wire the complex input `x` to one side of the multiplier and the NCO output to the other. Connect the product to `y` and branch the NCO output to `lo` so we can check it on its own.\nFlow saves each graph as plain JSON in a `.flow` file, so AI agents can help you iterate on the design and debug it.",
    "hierarchy": "The NCO is a hierarchical block. Inside it, a second flowgraph generates the tone we’ll use to shift the input. Select `nco` and press `Ctrl+M` to look inside. Follow `tuning` to the phase accumulator. At our settings, the phase moves back 22.5° each clock. The adder applies `phase_offset` before `phase_to_complex` converts the angle into a complex sample. Click `frequency_translator` to go back. Connect `tuning` and `phase_offset` to the matching NCO ports and tie `phase_reset` to zero.",
    "vectors": "Let’s check the first sample before writing a test. In Vectors, enter `14189+8192j` for `x`. Set `tuning` to `4026531840` and `phase_offset` to `536870912`. These 32-bit values encode the frequency shift and starting phase. Click Step 1 clock. The NCO’s output register starts at zero. Select After edge to see the first tone sample on `lo`.",
    "testbench": "Now drive the same ports for 256 clocks. In Testbench, open `translate.py`. The keys in `inputs` match the port names on the graph. We give `x` a new complex sample each clock and hold the NCO settings constant. Run the test to check the frequency and phase of `run[\"y\"]`.",
    "results": "What happens if we start the oscillator at a different angle? In Results, choose Run all with co-simulation. The six tests include a negative phase and a full turn. Open `translate` to compare the measured first sample with our prediction of 75°. The RTL column tells you whether the exported Verilog matched the model.",
    "plots": "Open Plots for `translate` and compare the two blue traces over the same stretch of time. The input completes a cycle every eight clocks. The output takes sixteen, just what we’d expect after halving the frequency.",
    "signals": "Open Signals and move to clock 27. At this point `lo_im` is zero and `lo_re` is −32767, so the oscillator is pointing along the negative real axis. Choose Show on graph to see how that changes the sign of each component at the mixer output.",
    "waveforms": "Back in Results, open the waveform for `translate`. Zoom in until you can read individual samples on `y_re`, the real part of the output. Click a sample to place the red cursor. The column beside the signal names shows the value of every signal at that instant.",
    "verilog": "Return to Flowgraph and click Show HDL. Select `mixer` to find the lines of Verilog that multiply the complex samples. To go the other way, click the NCO instance in the code and watch Flow select the oscillator on the graph.",
    "synthesis": "How much hardware does the translator use? Open Synthesis, choose the Xilinx 7-series target and click Run Synthesis. Yosys mapped this design to four DSP48 blocks. Compare that count with the four real multiplications in the mixer’s Verilog."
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
