import {Block} from './Block.ts';
import {RAM} from './RAM.ts';

export class SimpleDualRAM extends Block {
    constructor() {
        const single = new RAM();
        super({...single, id:'simpleDualRAM', name:'Simple dual-port RAM',
            description:'One writer and independent reader, shared clock, one-edge read latency. Collision mode applies only to matching addresses. Reset clears output, not memory.',
            inputPorts:[
                {...single.inputPorts[0], description:'Unsigned write address'},
                single.inputPorts[1],
                {...single.inputPorts[0], id:'din_2', name:'din_2', description:'Independent unsigned read address'},
                single.inputPorts[2],
            ],
        });
    }
}
