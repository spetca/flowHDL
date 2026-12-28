const demo = document.querySelector('#addition-demo');
const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
let resume = true;
const playback = new IntersectionObserver(([entry]) => {
    if (entry.intersectionRatio >= 0.45) {
        if (resume && !reducedMotion.matches) demo.play().catch(() => {});
    } else if (!entry.isIntersecting) {
        resume = !demo.paused || demo.currentTime === 0;
        demo.pause();
    }
}, {threshold: [0, 0.45]});
playback.observe(demo);

// Some static hosts return the entire MP4 for a byte range. On the first
// jump outside the seekable range, use a local copy for all subsequent seeks.
let localRecording;
async function jumpToClock(time) {
    resume = false;
    demo.pause();
    demo.scrollIntoView({block: 'center'});

    if (!demo.seekable.length || time > demo.seekable.end(0)) {
        localRecording ??= fetch(demo.src).then(async response => {
            if (!response.ok) throw new Error('Could not load the recording');
            demo.src = URL.createObjectURL(await response.blob());
            demo.load();
        }).catch(() => {
            // Leave native playback available and allow a later click to retry.
            localRecording = undefined;
        });
        await localRecording;
    }
    demo.currentTime = time;
}

for (const link of document.querySelectorAll('#addition [data-time]')) {
    link.addEventListener('click', () => jumpToClock(Number(link.dataset.time)));
}

const contents = document.querySelector('.contents');
const links = [...contents.querySelectorAll('a[href^="#"]')];
const sections = links.map(link => document.querySelector(link.hash));
const menu = document.createElement('select');
menu.setAttribute('aria-label', 'Jump to section');
menu.add(new Option('In this article', '#top'));
links.forEach(link => menu.add(new Option(link.textContent, link.hash)));
menu.addEventListener('change', () => { location.hash = menu.value; });
contents.append(menu);
let active;
function followScroll() {
    const atEnd = window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 2;
    const readingLine = Math.max(115, window.innerHeight * 0.24);
    const index = atEnd ? links.length - 1 : sections.findLastIndex(s => s.getBoundingClientRect().top <= readingLine);
    if (index === active) return;
    links[active]?.removeAttribute('aria-current');
    links[index]?.setAttribute('aria-current', 'location');
    menu.selectedIndex = index + 1;
    active = index;
}
window.addEventListener('scroll', followScroll, {passive: true});
window.addEventListener('resize', followScroll);
followScroll();

// Each graph is also a direct link to its full-resolution capture.
const viewer = document.createElement('dialog');
viewer.setAttribute('aria-label', 'Expanded flowgraph');
const close = document.createElement('button');
close.textContent = 'Close ×';
const image = document.createElement('img');
viewer.append(close, image);
document.body.append(viewer);
viewer.addEventListener('click', event => {
    if (event.target === image) image.classList.toggle('full');
    else viewer.close();
});
for (const link of document.querySelectorAll('.capture')) {
    link.addEventListener('click', event => {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        image.classList.toggle('full', window.innerWidth < 700);
        image.src = link.href;
        image.alt = link.querySelector('img').alt;
        viewer.showModal();
        viewer.scrollTo(0, 0);
    });
}
