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

// Pairs of editor captures from Load inputs and Step 1 clock.
(() => {
    const link = document.querySelector('.pipeline a');
    const image = link.querySelector('img');
    const frames = [
        [2,0,0], [2,2,4],
        [4,2,4], [4,4,8],
        [-3,4,8], [-3,-3,-6],
        [6,-3,-6], [6,6,12],
        [1,6,12], [1,1,2],
        [0,1,2], [0,0,0],
    ];
    const phase = document.querySelector('#edge-phase');
    const toggle = document.querySelector('#playback-toggle');
    const motion = matchMedia('(prefers-reduced-motion: reduce)');
    let playing = !motion.matches;
    let current = 0;
    let timer;
    function schedule() {
        clearTimeout(timer);
        if (!playing || document.hidden) return;
        const next = (current + 1) % frames.length;
        const frame = new Image();
        const before = next % 2 === 0;
        const edge = Math.floor(next / 2) + 1;
        frame.src = (before ? 'media/before-' : 'media/clock-') + edge + '.png';
        timer = setTimeout(() => {
            if (frame.complete && frame.naturalWidth) {
                current = next;
                const [x, held, y] = frames[current];
                phase.textContent = (before ? 'Before' : 'After') + ' edge ' + edge;
                image.alt = `Flow Vectors ${before ? 'before' : 'after'} rising edge ${edge}. Input ${x}, delay output ${held}, gain output ${y}.`;
                link.href = image.src = frame.src;
            }
            schedule();
        }, 1600);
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
