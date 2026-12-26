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

// Keep the playback position when opening or closing the larger view.
function initReplay(panel, label) {
    const video = panel.querySelector('video');
    const toggle = panel.querySelector('button');
    const dialog = document.querySelector('#replay-view');
    const motion = matchMedia('(prefers-reduced-motion: reduce)');
    let playing = !motion.matches;
    // Let visitors see the start of each feature demonstration when they scroll to it.
    let inView = true;
    if (panel.dataset.recording) {
        inView = false;
        new IntersectionObserver(([entry]) => {
            inView = entry.intersectionRatio >= 0.25;
            update();
        }, {threshold: 0.25}).observe(panel);
    }

    function update() {
        if (playing && inView && !panel.hidden && !document.hidden && !dialog.open) {
            video.play().catch(error => {
                if (error.name === 'AbortError') return;
                playing = false;
                update();
            });
        } else {
            video.pause();
        }
        toggle.textContent = playing ? 'Ⅱ' : '▶';
        toggle.setAttribute('aria-label', (playing ? 'Pause ' : 'Play ') + label);
    }

    toggle.hidden = false;
    toggle.onclick = () => { playing = !playing; update(); };
    document.addEventListener('visibilitychange', update);
    motion.onchange = () => {
        playing = !motion.matches;
        if (!playing) dialog.querySelector('video')?.pause();
        update();
    };
    video.parentElement.onclick = event => {
        if (video.error || event.ctrlKey || event.metaKey || event.shiftKey) return;
        event.preventDefault();
        video.pause();
        const large = video.cloneNode(false);
        large.controls = true;
        large.muted = true;
        large.preload = 'auto';
        dialog.setAttribute('aria-label', label);
        dialog.append(large);
        large.currentTime = video.currentTime;
        dialog.showModal();
        if (playing) large.play().catch(() => {});
        dialog.onclose = () => {
            playing = !large.paused;
            large.pause();
            if (large.readyState) video.currentTime = large.currentTime;
            large.remove();
            update();
        };
    };
    dialog.onclick = event => {
        if (event.target === dialog || event.target.tagName === 'BUTTON') dialog.close();
    };
    update();
    return update;
}
