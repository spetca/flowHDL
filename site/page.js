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
    hierarchy:'A single block can contain an entire flowgraph. Here we’ve opened the oscillator inside the frequency translator. Select a module and press ⌘L on Mac or Ctrl+L on Windows and Linux to look inside. Click the parent name above the graph to go back.',
    graph:'Flow saves each graph as plain JSON in a `.flow` file, making it easy for AI agents to read and edit. You can also debug your circuit directly on the graph, one clock at a time.',
    vectors:'The Vectors tab lets you quickly check how your circuit behaves at specific input values or under different operating conditions. Enter a short sequence of samples and step through it one clock at a time to see the values on each wire.',
    testbench:'The Testbench tab lets you write and manage individual Python unit tests for your hardware design. In this example, we pass an `inputs` dictionary to `sim.simulate()`. Each key is an input port name from the graph. Flow drives `x` with one value per clock, starting at 0 and ending at 3. After the run, `run["y"]` gives us the samples captured at output port `y`.',
    results:'See which tests passed on their last run and which Git revision each one used. Each result shows how long the test took and how many clocks it simulated. Expand a result to replay a capture in an RTL simulator.',
    plots:'Plot input and output samples together. Use Python to compare a signal with a reference or inspect its frequency spectrum.',
    signals:'Search captured signals and pick a clock to inspect exact values. Show that clock on the graph without rerunning the test.',
    waveforms:'Open a VCD recording in the built-in Surfer viewer. Zoom in on clock edges to see when signals change relative to each other.',
    verilog:'Generate synthesizable Verilog and view it beside the graph. Select a block to highlight its RTL, or follow a linked line back to the block.',
    synthesis:'Flow uses Yosys to estimate how much of a Xilinx 7-series FPGA your design will use. The report breaks down logic usage by LUTs and registers. It also shows memory and DSP counts.'
};
const tabs=[...document.querySelectorAll('[data-view]')];
function view(button){
    const key=button.dataset.view;
    $('#testbench-example').hidden=key!=='testbench';
    tabs.forEach(b=>b.setAttribute('aria-pressed',b===button));
    const image=$('#shot img');
    image.src=$('#shot').href='media/'+key+'.png';
    image.alt=descriptions[key];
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
for(const link of document.querySelectorAll('#layers a'))link.onclick=event=>{
    event.preventDefault();
    view(link.getAttribute('href')==='#rtl'?$('#rtl'):tabs[0]);
    location.hash='editor';
    $('#editor').scrollIntoView();
};
const player=$('#demo');
$('a[href="#demo"]').onclick=event=>{
    event.preventDefault();
    player.showModal();
    $('video').play().catch(()=>{});
};
player.onclose=()=>$('video').pause();
player.onclick=event=>{if(event.target!==$('video'))player.close()};
const dialog=$('dialog'),photo=$('dialog img');
for(const link of document.querySelectorAll('.zoom'))link.onclick=e=>{
    e.preventDefault();
    photo.src=link.href;photo.alt=link.firstElementChild.alt;
    photo.classList.remove('full');
    dialog.showModal();
};
photo.onclick=()=>photo.classList.toggle('full');
dialog.onclick=e=>{if(e.target!==photo)dialog.close()};
const platforms=document.querySelectorAll('[data-os]');
for(const button of platforms)button.onclick=()=>{
    platforms.forEach(b=>b.setAttribute('aria-pressed',b===button));
    $('#commands').textContent=(button.dataset.os==='win'?String.raw`py -3.11 -m venv flow-build/.venv
flow-build/.venv/Scripts/python.exe -m pip install -r scripts/requirements-runtime.in`:`python3.11 -m venv flow-build/.venv
flow-build/.venv/bin/python -m pip install -r scripts/requirements-runtime.in`)+'\nnpm ci --prefix flow-hdl\nnpm run dev --prefix flow-hdl';
};
platforms[navigator.userAgent.includes('Windows')?1:0].click();
$('#copy').onclick=async()=>{
    try{await navigator.clipboard.writeText($('#commands').textContent);$('#copy').textContent='Copied ✓'}
    catch{window.getSelection().selectAllChildren($('#commands'));$('#copy').textContent='Selected'}
    setTimeout(()=>$('#copy').textContent='Copy commands',1700);
};

// Recorded samples only. The marker follows the selected clock within a 32-clock window.
const clock=$('#clock');
const samples=traces.model.length;
clock.max=samples;
for(const name of ['icarus','verilator']){
    const matches=traces.model.filter((value,i)=>value===traces[name][i]).length;
    $('#'+name+'-count').textContent=matches+' / '+samples;
}
const peak=Math.max(...traces.model.map(Math.abs));
function inspectClock(){
    const index=clock.valueAsNumber-1;
    $('#tick').textContent=clock.value+' / '+samples;
    for(const name of Object.keys(traces)) $('#'+name).textContent=traces[name][index];
    const start=Math.floor(index/32)*32;
    const x=i=>4+i*472/31;
    const y=v=>47-42*v/peak;
    $('#scope polyline').setAttribute('points',traces.model.slice(start,start+32).map((v,i)=>x(i)+','+y(v)).join(' '));
    for(const attr of ['x1','x2']) $('#scope line').setAttribute(attr,x(index-start));
    $('#scope circle').setAttribute('cx',x(index-start));
    $('#scope circle').setAttribute('cy',y(traces.model[index]));
}
clock.oninput=inspectClock;
inspectClock();
