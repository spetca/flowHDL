export type VectorSet = {name:string; inputs:Record<string,string>; signalUnits:boolean};

export function readVectorSets(value:unknown):VectorSet[] {
    if (value===undefined) return [];
    const names=new Set<string>();
    if (!Array.isArray(value)) throw Error('Invalid vector sets');
    return value.map(item=>{
        if (!item || typeof item.name!=='string' || !item.name.trim() || item.name.length>80 ||
            names.has(item.name) || typeof item.signalUnits!=='boolean' || !item.inputs ||
            typeof item.inputs!=='object' || Array.isArray(item.inputs) ||
            Object.values(item.inputs).some(v=>typeof v!=='string')) throw Error('Invalid or duplicate vector set');
        names.add(item.name);
        return {name:item.name,inputs:item.inputs,signalUnits:item.signalUnits};
    });
}
