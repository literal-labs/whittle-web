// A review-only playback. The normal app never imports this module or any traces.
import {createSculpture} from '../pixel-art.mjs';
import {revealChat,transferPosition,artInFlight,formatAnswer} from '../release-view.mjs';
const root=new URL('../',import.meta.url),el=id=>document.getElementById(id);
async function trace(path){
  const response=await fetch(new URL(path,root));
  if(!response.ok)throw Error('Missing recorded design sample');
  return response.json();
}
const [chat,performanceReport]=await Promise.all([
  trace('bench/results/dovetail-design/starter-examples.json'),
  trace('bench/results/dovetail-m2-pro-release/candidate.json')
]);
const art=createSculpture(el('pixels')),scene=document.documentElement.dataset.previewScene;
const empty=el('empty').cloneNode(true);
function dock(){
  const compact=!el('workspace').hidden;
  const slot=el(compact?(el('benchmark').hidden?'chat-art':'bench-art'):'hero-art-slot');
  if(!el('sculpture').closest('.handoff-overlay'))slot.append(el('sculpture'));
  if(!artInFlight())art.compact(compact);
}
function openChat(){el('welcome').hidden=true;el('workspace').hidden=false;art.change('ready');dock();}
el('file').disabled=true;el('document-file').disabled=true;el('download').disabled=true;
el('checkpoint').textContent=performanceReport.checkpoint.name;
el('runtime').textContent='Apple M2 Pro · WebGPU';el('status').textContent='Design preview · recorded conversation';
function showStarters(){
  el('log').replaceChildren(empty.cloneNode(true));el('reset').disabled=true;
  el('document-preview').hidden=true;el('document-hint').textContent='';
}
function showExample(kind){
  const example=chat[kind];
  if(scene==='thinking'||scene==='examples'){art.change(kind==='think'?'thinking':kind==='file'?'reading':'writing');el('mark-label').textContent=kind==='think'?'Thinking':kind==='file'?'Reading file':'Writing';}
  el('log').replaceChildren();el('reset').disabled=false;
  el('thinking').checked=kind==='think';el('local-tools').checked=kind!=='think';
  el('document-preview').hidden=kind!=='file';el('document-preview').open=false;
  el('document-hint').textContent=kind==='file'?'field-notes.txt · read locally with each message':'';
  el('document-preview').querySelector('pre').textContent=kind==='file'?'Workshop field notes\nThe marigold workshop meets in Studio 17.\nBring a pencil and a sketchbook.':'';
  for(const [role,words] of [['You',example.question],['Whittle',example.answer]]){
    const message=document.createElement('div'),label=document.createElement('strong');
    message.className='message';message.dataset.role=role==='You'?'user':'assistant';label.textContent=role;message.append(label);
    if(role==='Whittle')for(const [title,text] of example.activity){
      const details=document.createElement('details'),summary=document.createElement('summary'),body=document.createElement('pre');
      details.className='activity';summary.textContent=title;body.textContent=text;details.append(summary,body);message.append(details);
      if(title==='Thinking'){const text=document.createTextNode(body.textContent);body.replaceWith(text);formatAnswer(text);}
    }
    const content=document.createTextNode(words);message.append(content);if(role==='Whittle')formatAnswer(content);el('log').append(message);
  }
}
el('reset').onclick=showStarters;
el('log').addEventListener('click',event=>{
  const starter=event.target.closest('[data-starter]');if(starter)showExample(starter.dataset.starter);
});
el('status').textContent='Design preview · recorded conversation';
const link=document.createElement('a');link.href=root.href;link.target='_top';link.textContent='Open live chat';
el('status').append(' · ',link);
el('thinking').disabled=true;el('local-tools').disabled=true;el('document-file').disabled=true;
el('change-model').disabled=true;
if(scene==='examples')showStarters();else showExample(scene==='file'?'file':scene==='thinking'?'think':'calc');
el('bench-open').disabled=false;el('bench-run').disabled=true;
el('bench-status').textContent='Design preview · recorded benchmark';el('bench-table').hidden=false;
for(const row of performanceReport.summary.filter(s=>s.name.startsWith('gen_mtp0_'))){
  const tr=document.createElement('tr'),m=row.metrics,sec=v=>(v.median/1000).toFixed(2)+' s';
  for(const value of [row.name,row.runs,sec(m.textPaintMs),sec(m.ttftMs),sec(m.completionMs),m.promptTps.median.toFixed(2),m.decodeTps.median.toFixed(2),m.p95GapMs.median.toFixed(1)+' ms','pass']){
    const td=document.createElement('td');td.textContent=value;tr.append(td);
  }
  el('bench-summary').append(tr);
}
const aggregate=performanceReport.generationAggregate;
el('bench-aggregate').hidden=false;el('bench-aggregate').textContent=aggregate.tokens.toLocaleString()+' delivered tokens · '+aggregate.tokenWeightedDecodeTps.toFixed(2)+' tok/s weighted';
if(scene==='download'){
  el('workspace').hidden=true;el('welcome').hidden=false;dock();
  // Give the opening cut a full stroke before simulating the transfer.
  await new Promise(resolve=>setTimeout(resolve,1450));
  el('transfer').hidden=false;el('welcome').classList.add('acquiring');
  const start=performance.now();let position=0,finished=false;
  const finish=()=>{
    if(finished)return;finished=true;clearInterval(timer);art.change('settle');
    el('transfer-label').textContent='Model ready';void revealChat(openChat,dock);
  };
  const timer=setInterval(()=>{
    const t=Math.min(1,(performance.now()-start)/11000);
    const part=t<.62?'download':t<.8?'verify':'loading';
    const fraction=part==='download'?t/.62:part==='verify'?(t-.62)/.18:(t-.8)/.2;
    const label=part==='download'?'Downloading':part==='verify'?'Verifying':'Loading layer '+Math.floor(fraction*32)+' of 32';
    el('transfer-label').textContent='Preview · '+label+(part==='loading'?'':' · '+Math.round(fraction*100)+'%');
    position=transferPosition(label,fraction,part==='loading',position);el('transfer-meter').value=position;art.change(part,fraction);
    if(t===1)finish();
  },90);
  el('cancel-load').onclick=finish;
}else{
  openChat();if(scene==='writing'){art.change('writing');el('mark-label').textContent='Writing';}if(scene==='thinking')showExample('think');if(scene==='benchmark')el('bench-open').click();dock();
}

if(scene==='activity'){
  const states=[['reading','Reading file','file'],['thinking','Thinking','think'],['writing','Writing','calc'],['ready','Ready','calc']];
  const picker=document.createElement('select');picker.setAttribute('aria-label','Choose animation state');
  for(const [id,label] of states)picker.add(new Option(label,id));
  function display(index){
    const [stage,label,example]=states[index];showExample(example);art.change(stage);
    el('mark-label').textContent=label;picker.selectedIndex=index;
  }
  el('status').replaceChildren('Animation preview · ',picker);
  display(0);
  const reduced=matchMedia('(prefers-reduced-motion: reduce)');
  const timer=setInterval(()=>{
    if(!document.hidden&&!reduced.matches&&!document.documentElement.classList.contains('motion-paused'))display((picker.selectedIndex+1)%states.length);
  },2600);
  picker.onchange=()=>{clearInterval(timer);display(picker.selectedIndex);};
  window.addEventListener('pagehide',()=>clearInterval(timer),{once:true});
}
