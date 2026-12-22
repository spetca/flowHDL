import assert from 'node:assert/strict';
import {blockContractCatalog} from '../flow-hdl/src/lib/BlockContracts.ts';
import {sanitizeIdentifier} from '../flow-hdl/src/lib/SignalNames.ts';
// Exercise the same block constructors and type propagation as the canvas.
import {readFileSync,existsSync} from 'node:fs';
import {isDiscoverableBlock} from '../flow-hdl/src/lib/LibraryOrganization.ts';
import {getFlowGraphJson} from '../flow-hdl/src/lib/ModuleGeneration.ts';
import {deriveOutputs,propagateWidth} from '../flow-hdl/src/lib/WidthPropagation.ts';
import {InPort} from '../flow-hdl/src/containers/InPort.ts';
import {OutPort} from '../flow-hdl/src/containers/OutPort.ts';

const root = new URL('../flow-hdl/src/',import.meta.url);
const source = readFileSync(new URL('hooks/controls/BlockHooks.ts',root),'utf8');
const cases = {};
const registered = new Set();

for (const [,name] of source.matchAll(/addBlock\((\w+), true\)/g)) {
    const path = new URL('containers/'+name+'.ts',root);
    const defs = await import(existsSync(path)?path:'../flow-hdl/src/containers/SignalRouting.ts');
    const block = new defs[name]();
    assert.ok(!registered.has(block.id), 'Duplicate constructor '+block.id);
    registered.add(block.id);
    // Legacy graphs still need hidden primitives in the step, batch and RTL comparison.
    if ((!isDiscoverableBlock(block.id) && !['ground','mux2','multiportSwitch'].includes(block.id)) || ['inPort','outPort'].includes(block.id)) continue;
    const nodes = [], edges = [];
    function add(data,id,x,y) {
        data.name = id;
        nodes.push({id,type:data.type,data,position:{x,y}});
    }
    function wire(source,sourceHandle,target,targetHandle) {
        edges.push({id:'e'+edges.length,type:'default',source,sourceHandle,target,targetHandle});
    }
    add(block,'unit',350,0);
    block.inputPorts.forEach((port,i)=>{
        const input = new InPort();
        input.outputPorts = [{...port,id:'dout_0',name:'dout_0'}];
        add(input,'x'+i,0,i*150);
        wire('x'+i,'dout_0','unit',port.id);
    });
    // Terminate has no output. Expose the tapped net to check it remains intact.
    const sink = block.id==='terminate';
    (sink ? block.inputPorts : block.outputPorts).forEach((port,i)=>{
        add(new OutPort(),'y'+i,720,i*150);
        wire(sink?'x0':'unit',sink?'dout_0':port.id,'y'+i,'din_0');
    });
    const propagated = edges.reduce((current,e)=>propagateWidth(e,current),nodes);
    cases[block.id] = getFlowGraphJson('check_'+block.id,propagated,edges);
}
assert.deepEqual(registered,new Set(Object.keys(blockContractCatalog.blocks).filter(k=>k!=='module')));
if (process.argv.includes('--contracts')) {
    const arithmetic = [];
    for (const id of ['adder','subtractor','multiplier']) {
        for (const dataType of ['int','fixed','complex']) {
            for (const lanes of [1,4]) {
                const inputs = [0,1].map(i=>({id:'din_'+i, widthValue:9+3*i, signed:i===1,
                    fractionBits:dataType==='int'?0:2+i, dataType, parallelization:lanes}));
                const output = deriveOutputs(id,inputs)[0].signal;
                arithmetic.push({id,inputs,output});
            }
        }
    }
    const names = ['','3 GHz','when?','class','async','0x','phase_α','x📡'];
    process.stdout.write(JSON.stringify({arithmetic,names:names.map(n=>[n,sanitizeIdentifier(n)])}));
} else process.stdout.write(JSON.stringify(cases));
