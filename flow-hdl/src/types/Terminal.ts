export type TerminalEvent={id:string} & ({data:string}|{exit:number});
export type TerminalInfo={cwd:string;signals:string;shell:string};
export interface TerminalBridge {
    start(id:string,project:string|null,cols:number,rows:number):Promise<TerminalInfo>
    write(id:string,data:string):void
    ack(id:string,length:number):void
    resize(id:string,cols:number,rows:number):void
    close(id:string):void
    attach(id:string,text:string):Promise<void>
    subscribe(callback:(packet:TerminalEvent)=>void):()=>void
}
