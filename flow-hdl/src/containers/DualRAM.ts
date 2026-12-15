import {Block} from './Block.ts';
import {SimpleDualRAM} from './SimpleDualRAM.ts';

export class DualRAM extends Block {
    constructor() {
        const base = new SimpleDualRAM();
        super({...base, id:'dualRAM', name:'Dual-port RAM',
            description:'One writer, independent reader and writer-address readback. Both outputs have one-edge latency and independent collision policies. Not true dual-port RAM.',
            outputPorts:[base.outputPorts[0], {...base.outputPorts[0],id:'dout_1',name:'dout_1',description:'Registered writer-address readback'}],
            params:[...base.params,{id:'writerMode',name:'Writer read during write',description:'Old word, new word, or held writer readback on writes',value:'read_first'}],
        });
    }
}
