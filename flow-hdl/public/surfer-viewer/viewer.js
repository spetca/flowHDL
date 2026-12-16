// This adapter targets the exact upstream commit recorded in vendor/surfer/PROVENANCE.json.
// No upstream HTML, service worker, network loader or unrestricted message bridge is used.
let inject_message, waves_loaded;

const send = message => inject_message(JSON.stringify(message));
const report = (state, error) => parent.postMessage({type: 'flow-vcd-state', state, error}, '*');
const fail = reason => {
    const message = reason instanceof Error ? reason.message : String(reason);
    const element = document.getElementById('error');
    element.textContent = message;
    element.hidden = window.parent !== window;
    report('error', message);
};
window.on_surfer_error = fail;
let loading = false;
let ready = false;
const boot = import('../vendor/surfer/surfer.js').then(async module => {
    await module.default();
    ({inject_message, waves_loaded} = module);
}, () => {
    throw Error('Surfer could not load. Check the viewer installation in README.md, then retry.');
});
boot.catch(fail);
const commands = {
    fit: {ZoomToFit: {viewport_idx: 0}},
    collapse: 'GroupFoldAll',
    expand: 'GroupUnfoldAll',
    binary: {VariableFormatChange: ['CurrentSelection', 'Binary']},
    hex: {VariableFormatChange: ['CurrentSelection', 'Hexadecimal']},
    unsigned: {VariableFormatChange: ['CurrentSelection', 'Unsigned']},
    signed: {VariableFormatChange: ['CurrentSelection', 'Signed']},
    up: {MoveFocusedItem: ['Up', 1]},
    down: {MoveFocusedItem: ['Down', 1]},
};
async function queryLoaded() {
    let timer;
    try {
        return await Promise.race([waves_loaded(), new Promise((_, reject) => {
            timer = setTimeout(() => reject(Error('Surfer load timed out')), 20000);
        })]);
    } finally {clearTimeout(timer);}
}
function theme(value) {
    send({SelectTheme: value === 'light' ? 'light+' : 'dark+'});
}
addEventListener('message', async event => {
    if (event.source !== parent) return;
    const data = event.data;
    try {
        if (data?.type === 'flow-surfer-theme') {
            await boot;
            theme(data.theme);
        } else if (ready && data?.type === 'flow-surfer-command' && Object.hasOwn(commands, data.command)) {
            send(commands[data.command]);
        } else if (data?.type === 'flow-vcd-load' && !loading) {
            loading = true;
            if (typeof data.content !== 'string' || new TextEncoder().encode(data.content).length > 64 * 1024 * 1024
                || !data.content.includes('$enddefinitions') || !data.content.includes('$var')) throw Error('Invalid or oversized VCD');
            await boot;
            theme(data.theme);
            send({SetHierarchyStyle: 'Tree'});
            // Surfer's Rust URL loader rejects blob: URLs. Its bounded byte-loading API
            // avoids a localhost file server and never grants filesystem access.
            send({LoadFromData: [Array.from(new TextEncoder().encode(data.content)), 'Clear']});
            const deadline = Date.now() + 20000;
            while (!await queryLoaded()) {
                if (Date.now() > deadline) throw Error('Surfer could not load this VCD within 20 seconds');
                await new Promise(resolve => setTimeout(resolve, 50));
            }
            // Populate top scopes as nested, foldable groups. Names stay structured, never commands.
            const header = data.content.split('$enddefinitions')[0];
            let depth = 0;
            for (const match of header.matchAll(/\$(scope|upscope)\b([^$]*)\$end/g)) {
                if (match[1] === 'upscope') depth--;
                else {
                    if (depth === 0) {
                        const name = match[2].trim().split(/\s+/)[1];
                        if (name) send({AddScopeAsGroup: [{strs: [name], id: 'None'}, true]});
                    }
                    depth++;
                }
            }
            send(commands.fit);
            // Query after a paint so queued scope operations have been consumed.
            await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
            ready = true;
            report('ready');
        }
    } catch (reason) {fail(reason);}
});
