// Read visible port labels after opening each recorded design through the UI.
const {readFileSync, readdirSync, writeFileSync, mkdtempSync} = require('node:fs');
const {join} = require('node:path');
const {tmpdir} = require('node:os');

function lanes(channel, trace, index) {
    const result = [];
    for (const {name, lane, component} of channel.physical) {
        const value = trace[name][index];
        if (component === 'im') result[lane ?? 0] += (value < 0 ? '' : '+') + value + 'j';
        else result[lane ?? 0] = String(value);
    }
    return result;
}

module.exports = async function checkWires(directory, {dialog, button, click, evaluate, until}) {
    const folder = mkdtempSync(join(tmpdir(), 'flow-wires-'));
    let file;
    dialog.showOpenDialog = async () => ({canceled: false, filePaths: [file]});
    const cases = readdirSync(directory).filter(f => f.endsWith('.json'));
    if (cases.length < 71) throw Error('Missing RTL captures');
    for (const entry of cases) {
        const data = JSON.parse(readFileSync(join(directory, entry), 'utf8'));
        const id = entry.slice(0, -5);
        const {graph} = data.module;
        file = join(folder, id + '.flow');
        writeFileSync(file, JSON.stringify({...data.module, id, name: id, format: 'flow-project',
            formatVersion: 2, tests: [], simState: {}}));
        await button('Open Project');
        await button('Vectors', '[aria-label="Workspace"] button');
        await until(id + ' block layout', `(() => {
            const boxes = [...document.querySelectorAll('.react-flow__node')].map(n => n.getBoundingClientRect());
            return boxes.length === ${graph.nodes.length} && boxes.every(a => a.width && a.height && boxes.every(b =>
                a === b || a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top));
        })()`);
        const fields = {};
        const outputs = [];
        for (const channel of data.channels) {
            if (channel.role === 'output') {
                const node = decodeURIComponent(channel.id.split('/')[1]);
                const edge = graph.edges.find(e => e.target === node);
                outputs.push({channel, key: edge.source + '/' + edge.sourceHandle});
            } else {
                for (let j = 0; j < channel.lanes; j++) {
                    const label = channel.name + (channel.lanes > 1 ? ' [lane ' + j + ']' : '');
                    fields[label] = [0, 1, 2].map(i => lanes(channel, data.inputs, i)[j]).join(', ');
                }
            }
        }
        for (const [name, value] of Object.entries(fields)) {
            const selector = '[aria-label="Stimulus vector for ' + name + '"]';
            const field = 'document.querySelector(' + JSON.stringify(selector) + ')';
            await until(id + ' ' + name, '!!' + field);
            await evaluate(`(() => {
                const el = ${field};
                Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, ${JSON.stringify(value)});
                el.dispatchEvent(new Event('input', {bubbles: true}));
            })()`);
        }
        for (let i = 0; i < 3; i++) {
            await button('Step 1 clock');
            await until(id + ' clock', `document.querySelector('[aria-label="Vector position"] strong')?.textContent === 'Clock ${i+1}'`);
            for (const phase of data.sequential ? ['pre_edge', 'post_edge'] : ['pre_edge']) {
                const inspect = '[aria-label="Inspect registered values"]';
                if (phase === 'post_edge') {
                    await evaluate(`document.querySelector('${inspect}').closest('details').open=true`);
                    await click(inspect);
                }
                const expected = outputs.map(({channel, key}) => {
                    const values = lanes(channel, data[phase], i);
                    return [key, values.length > 1 ? '[' + values.join(', ') + ']' : values[0]];
                });
                if (id === 'logicalOr') {
                    for (const pin of ['x0', 'x1']) expected.push([pin + '/dout_0', String(data.inputs[pin][i])]);
                }
                await until(id + ' ' + phase + ' sample ' + i + ' ' + JSON.stringify(expected), `(() => {
                    const labels = new Map([...document.querySelectorAll('[data-sim-value-mode="raw"]')]
                        .map(e => [e.dataset.source + '/' + e.dataset.port, e.textContent]));
                    return ${JSON.stringify(expected)}.every(([key, value]) => labels.get(key) === value);
                })()`);
                if (phase === 'post_edge') await click(inspect);
            }
        }
        console.log(id, 'wire labels matched');
        await click('[title="Home"]');
    }
};
