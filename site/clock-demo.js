// Fixed illustration. Each sample stores the displayed value and raw integer pair.
(() => {
    const zero = ['0+0j', '0+0j'];
    const a = ['0.25+0.5j', '8192+16384j'];
    const b = ['-0.5+0.25j', '-16384+8192j'];
    const c = ['0.75-0.25j', '24576-8192j'];
    const d = ['-0.25-0.5j', '-8192-16384j'];
    const frames = [
        [a, zero, zero],
        [b, a, ['0.5+1j', '16384+32768j']],
        [c, b, ['-1+0.5j', '-32768+16384j']],
        [d, c, ['1.5-0.5j', '49152-16384j']],
        [zero, d, ['-0.5-1j', '-16384-32768j']]
    ];
    const wires = document.querySelectorAll('#timing .wire');
    let tick = 0;
    function show() {
        document.querySelector('#step-count').textContent = 'Clock ' + (tick + 1);
        frames[tick % frames.length].forEach(([actual, raw], i) => {
            wires[i].querySelector('strong').textContent = actual;
            wires[i].querySelector('small').textContent = 'Raw ' + raw;
            wires[i].classList.toggle('zero', raw === '0+0j');
        });
    }
    document.querySelector('#step').onclick = () => { tick++; show(); };
    show();
})();

// Recorded pipeline samples. Show the input first, then the post-edge delay and gain.
(() => {
    const samples = [[2,2,4], [4,4,8], [-3,-3,-6], [6,6,12], [1,1,2], [0,0,0]];
    const graph = document.querySelector('.pipeline');
    const traces = graph.querySelectorAll('.trace');
    const toggle = graph.querySelector('button');
    const motion = matchMedia('(prefers-reduced-motion: reduce)');
    let playing = !motion.matches;
    let sample = 0;
    let stage = 2;
    let timer;
    function advance() {
        traces[stage].classList.remove('active');
        stage = (stage + 1) % traces.length;
        if (stage === 0) {
            sample = (sample + 1) % samples.length;
            graph.querySelector('#sample-clock').textContent = 'Clock ' + (sample + 1) + ' / ' + samples.length;
        }
        traces[stage].firstElementChild.textContent = samples[sample][stage];
        traces[stage].classList.add('active');
        schedule();
    }
    function schedule() {
        clearTimeout(timer);
        const running = playing && !document.hidden;
        graph.classList.toggle('paused', !running);
        if (running) timer = setTimeout(advance, stage === 2 ? 1600 : 650);
    }
    function setPlaying(value) {
        playing = value;
        toggle.textContent = playing ? 'Ⅱ' : '▶';
        toggle.setAttribute('aria-label', (playing ? 'Pause' : 'Play') + ' simulation replay');
        schedule();
    }
    toggle.hidden = false;
    toggle.onclick = () => setPlaying(!playing);
    motion.onchange = () => setPlaying(!motion.matches);
    document.addEventListener('visibilitychange', schedule);
    setPlaying(playing);
})();
