import {Block} from './Block.ts';
import {RAM} from './RAM.ts';

export class TrueDualRAM extends Block {
    constructor() {
        const base = new RAM();
        super({...base,id:'trueDualRAM',name:'True dual-port RAM',
            description:'Two shared-clock read/write ports. Same-address simultaneous writes are suppressed and raise Collision; simulation reports an error. One-edge reads; reset preserves memory.',
            inputPorts:[base.inputPorts[0],base.inputPorts[1],
                {...base.inputPorts[0],id:'din_2',name:'din_2'},
                {...base.inputPorts[1],id:'din_3',name:'din_3'},
                {...base.inputPorts[2],id:'we_a',name:'we_a'},
                {...base.inputPorts[2],id:'we_b',name:'we_b'}],
            outputPorts:[base.outputPorts[0],{...base.outputPorts[0],id:'dout_1',name:'dout_1'},
                {id:'dout_2',name:'collision',description:'Registered forbidden-write collision',widthValue:1,signed:false,dataType:'int',parallelization:1}],
            params:[base.params[0],base.params[2],
                {id:'modeA',name:'A read during write',description:'Read policy for writes from either port',value:'read_first'},
                {id:'modeB',name:'B read during write',description:'Read policy for writes from either port',value:'read_first'}],
        });
    }
}
