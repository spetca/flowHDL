import assert from 'node:assert/strict';
import {blockContractCatalog} from '../flow-hdl/src/lib/BlockContracts.ts';
import {sanitizeIdentifier} from '../flow-hdl/src/lib/SignalNames.ts';
// Exercise the same block constructors and type propagation as the canvas.
import {primitiveCatalog} from '../flow-hdl/src/lib/PrimitiveCatalog.ts';
import {isDiscoverableBlock} from '../flow-hdl/src/lib/LibraryOrganization.ts';
import {getFlowGraphJson} from '../flow-hdl/src/lib/ModuleGeneration.ts';
import {connectTypes} from '../flow-hdl/src/lib/TypePropagation.ts';
import {InPort} from '../flow-hdl/src/containers/InPort.ts';
import {OutPort} from '../flow-hdl/src/containers/OutPort.ts';

const cases = {};
const registered = new Set(primitiveCatalog.keys());
for (const Constructor of primitiveCatalog.values()) {
    const block = new Constructor();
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
    // A sink has no output. Expose the tapped net to check it remains intact.
    const sink = ['terminate','assertion'].includes(block.id);
    (sink ? block.inputPorts : block.outputPorts).forEach((port,i)=>{
        add(new OutPort(),'y'+i,720,i*150);
        wire(sink?'x0':'unit',sink?'dout_0':port.id,'y'+i,'din_0');
    });
    const propagated = edges.reduce((current, e) => connectTypes({nodes: current, edges}, e),nodes);
    cases[block.id] = getFlowGraphJson('check_'+block.id,propagated,edges);
}
assert.deepEqual(registered,new Set(Object.keys(blockContractCatalog.blocks).filter(k=>k!=='module')));
if (process.argv.includes('--contracts')) {
    const names = ['','3 GHz','when?','class','async','0x','phase_α','x📡'];
    process.stdout.write(JSON.stringify({names:names.map(n=>[n,sanitizeIdentifier(n)])}));
} else process.stdout.write(JSON.stringify(cases));
