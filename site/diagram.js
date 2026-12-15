// An orthographic projection. Each surface uses the same local (u, v, height) coordinates.
(() => {
const ink='var(--graphite)', signal='var(--signal)', shade='#b9bab7';
let plate=155;
const project=(u,v,h=0)=>[390+u-v,plate+(u+v)*.51-h];
const pt=(...p)=>project(...p).map(v=>+v.toFixed(2)).join(',');
const path=(points,fill='none',attrs='')=>`<path d="M${points.map(p=>pt(...p)).join('L')}${fill==='none'?'':'Z'}" fill="${fill}" ${attrs}/>`;
function box(u,v,w,d,b,h,color='white',front=shade,side='#dedfdb'){
    const r=u+w,t=v+d;
    return path([[u,t,b],[r,t,b],[r,t,h],[u,t,h]],front)
        +path([[r,v,b],[r,t,b],[r,t,h],[r,v,h]],side)
        +path([[u,v,h],[r,v,h],[r,t,h],[u,t,h]],color);
}
const onPlane=(u,v,z,content)=>`<g transform="matrix(1 .51 -1 .51 ${project(u,v,z).join(' ')})">${content}</g>`;
const via=(u,v,z,r=3,fill='white')=>onPlane(u,v,z,`<circle r="${r}" fill="${fill}"/>`);
const label=(u,v,z,text,size=15)=>onPlane(u,v,z,`<text text-anchor="middle" dominant-baseline="central" style="font-size:${size}px">${text}</text>`);
const wire=(points,width=1.6)=>path(points,'none',`stroke-width="${width}"`);
const layer=(href,title,art)=>`<a href="#${href}" aria-label="${title}"><g class="part">${art}</g></a>`;
let svg=`<g stroke="${ink}" stroke-linejoin="round" stroke-width="1.1">`;
for(const [u,v] of [[-150,110],[150,-110],[150,110],[-150,-110]]){
    svg+=path([[u,v,0],[u,v,-267]],'none','stroke-dasharray="6 6" opacity=".45"');
}
// Bare substrate and package.
plate=424;
const board=box(-150,-110,300,220,-9,0,'#efefec','#9d9f9c','#c9cbc7')
    +box(-58,-58,116,116,0,20,'#fffaf5',signal,shade)
    +label(0,0,20,'FPGA',22);
svg+=layer('rtl','Open the Verilog view',board);
// Editor graph.
plate=151;
let graph=box(-150,-110,300,220,-5,0,'#fdfcf9');
for(const run of [[[-69,-56,11],[-48,-56,11],[-48,-34,11],[-27,-34,11]],[[-39,49,11],[-33,49,11],[-33,1,11],[-27,1,11]],[[43,-17,11],[89,-17,11]]]){
    graph+=`<g stroke="${signal}">`+wire(run,3);
    for(const node of run.slice(1,-1))graph+=via(...node,3,signal);
    graph+='</g>';
}
const block=(u,v,w,d,text,height=22)=>box(u-w/2,v-d/2,w,d,0,height,'white',text==='×'?signal:shade)+label(u,v,height,text,text==='×'?45:17);
graph+=block(-99,-56,60,44,'IN')+block(-80,49,82,64,'NCO',29)+block(8,-17,70,72,'×',32)+block(116,-17,54,43,'OUT');
svg+=layer('editor','Explore the flowgraph',graph);
document.getElementById('layers').innerHTML=svg+'</g>';
})();
