const query=document.querySelector('input');
const filters=document.querySelectorAll('.tabs button');
const groups=document.querySelectorAll('[data-kind]');
const empty=document.querySelector('#empty');
let kind='All';
const normalize=s=>s.toLowerCase().replace(/[_-]/g,' ');
function filter(){
    const terms=normalize(query.value.trim()).split(/\s+/);
    let count=0;
    for(const group of groups){
        let visible=0;
        for(const row of group.querySelectorAll('details')){
            const text=normalize([group.querySelector('h3').textContent,row.id,row.textContent].join(' '));
            row.hidden=(kind!=='All' && kind!==group.dataset.kind) || !terms.every(t=>text.includes(t));
            if(!row.hidden)visible++;
        }
        group.hidden=!visible;
        count+=visible;
    }
    for(const button of filters)button.setAttribute('aria-pressed',button.textContent===kind);
    document.querySelector('output').textContent=count+(count===1?' entry':' entries');
    empty.hidden=count!==0;
}
query.oninput=filter;
for(const button of filters)button.onclick=()=>{kind=button.textContent;filter()};
function reset(){kind='All';query.value='';filter()}
empty.querySelector('button').onclick=()=>{reset();query.focus()};
function reveal(){
    const entry=document.getElementById(location.hash.slice(1));
    if(entry?.matches('details')){
        if(entry.hidden)reset();
        entry.open=true;
        entry.scrollIntoView();
    }
}
filter();
window.addEventListener('hashchange',reveal);
reveal();
