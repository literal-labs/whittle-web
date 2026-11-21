import {installBenchmark} from './bench/panel.mjs';
import {acquireCheckpoint,hasCachedCheckpoint,holdSavedModel} from './checkpoint.mjs';
import {createSculpture} from './pixel-art.mjs';
import {revealChat,transferPosition,cancelReveal,artInFlight} from './release-view.mjs';
import {createAnswer} from './markdown-view.mjs';
import {installChatSettings} from './settings-panel.mjs';
import {inspectDevice} from './device.mjs';
import {installLocalSetup} from './local-setup.mjs';
import {prepareDocument} from './documents.mjs';
import {installWikiLibrary} from './wikipedia-panel.mjs';
import {searchWiki,packs} from './wikipedia.mjs';
import {toolLabels,wikipediaResult,withWikipediaEvidence} from './chat-tools.mjs';
const el=id=>document.getElementById(id);
const file=el('file'),prompt=el('prompt'),status=el('status'),log=el('log'),submit=el('submit'),reset=el('reset');
const getChatSettings=installChatSettings();
const wiki=installWikiLibrary();
const wikiSources=new Map();
let pendingSearch;
const art=createSculpture(el('pixels'));
const motionButton=el('motion-control');
motionButton.onclick=()=>{
  const paused=document.documentElement.classList.toggle('motion-paused');
  art.pause(paused);motionButton.textContent=paused?'Resume animation':'Pause animation';
  motionButton.setAttribute('aria-pressed',String(paused));
};
function placeArt(){
  const small=!el('workspace').hidden;
  const slot=el(small?(el('benchmark').hidden?'chat-art':'bench-art'):'hero-art-slot');
  if(artInFlight() && el('sculpture').closest('.handoff-overlay'))return;
  if(el('sculpture').parentNode!==slot)slot.append(el('sculpture'));
  if(!artInFlight())art.compact(small);
}
new MutationObserver(placeArt).observe(el('benchmark'),{attributes:true,attributeFilter:['hidden']});
document.addEventListener('pointerdown',()=>art.burst(6),{passive:true});
document.addEventListener('keydown',e=>{if(!e.repeat)art.burst(2,true);},{passive:true});
const query=new URLSearchParams(location.search);
let worker,phase='empty',history=[],response,count=0,request=0,transfer,thoughts=new Map(),toolEntries=new Map();
let cached=false,attachment=null,fromDownload=false,loadPosition=0;
const updateStorage=installLocalSetup(refreshCache);
let releaseSaved,attachmentTicket=0;
function mark(stage,label){
  if(el('mark-label').textContent!==label)el('mark-label').textContent=label;
  art.change(stage);
}
function setAttachment(file){
  el('attachment-error').hidden=true;
  attachment={id:crypto.randomUUID(),file};
  el('local-tools').checked=true;wiki.sync();
  el('document-hint').textContent=file.name+' · read locally with each message';
  el('remove-document').hidden=false;
  el('document-preview').open=false;el('document-preview').hidden=false;
  el('document-preview').querySelector('pre').textContent='';
}
el('document-preview').ontoggle=async()=>{
  const selected=attachment;
  if(!el('document-preview').open || !selected)return;
  try{
    const excerpt=await selected.file.slice(0,8192).text();
    if(selected===attachment)el('document-preview').querySelector('pre').textContent=excerpt+(selected.file.size>8192?'\n…':'');
  }catch{if(selected===attachment)el('document-preview').querySelector('pre').textContent='This file could not be read. Choose it again.';}
};
function forgetDocument(){attachmentTicket++;el('attachment-error').hidden=true;attachment=null;el('document-preview').open=false;el('document-preview').hidden=true;el('document-preview').querySelector('pre').textContent='';el('document-hint').textContent='';el('remove-document').hidden=true;el('document-file').value='';}
const benchmark=installBenchmark({getWorker:()=>worker,lock:busy=>state(busy?'benchmark':worker?'ready':'empty')});
window.whittleBenchmark=benchmark;
function state(value){
  const changed=phase!==value;phase=value;
  status.setAttribute('aria-live',value==='generating'||value==='stopping'?'off':'polite');
  const ready=value==='ready',loading=value==='loading'||value==='downloading',busy=!ready&&value!=='empty';
  el('bench-open').disabled=!ready;el('change-model').disabled=busy;
  file.disabled=busy;el('download').disabled=busy;el('document-file').disabled=!ready;el('remove-document').disabled=!ready;
  el('settings-open').disabled=busy;el('thinking').disabled=busy;el('local-tools').disabled=busy;
  prompt.disabled=!ready;if(changed)wiki.sync();reset.disabled=!ready||!history.length;
  submit.disabled=ready?!prompt.value.trim():value!=='generating';
  submit.textContent=value==='generating'||value==='stopping'?'Stop':'Send';
  el('transfer').hidden=!loading;el('welcome').classList.toggle('acquiring',loading);
  if(['generating','stopping','ready','attaching'].includes(value)){
    const [stage,label]=({generating:['generating','Reading prompt'],stopping:['ready','Stopping'],ready:['ready','Ready'],attaching:['reading','Reading file']})[value];mark(stage,label);return;
  }
  art.change(({empty:'idle',downloading:'download',loading:'loading',ready:'ready',generating:'generating',benchmark:'benchmark'})[value]??'idle');
}
function progress(label,fraction=null){
  status.textContent=label;el('transfer-label').textContent=label;
  art.change(label.startsWith('Verifying')?'verify':label.startsWith('Downloading')?'download':'loading',fraction);
  const meter=el('transfer-meter');
  loadPosition=transferPosition(label,fraction,fromDownload,loadPosition);meter.value=loadPosition;meter.setAttribute('aria-valuetext',label);
}
function clear(){
  el('chat-announcement').textContent='';history=[];forgetDocument();thoughts.clear();toolEntries.clear();log.replaceChildren();
  log.append(el('starter-template').content.cloneNode(true));wiki.sync();
}
log.addEventListener('click',event=>{
  const button=event.target.closest('[data-starter]');
  if(!button || phase!=='ready')return;
  const kind=button.dataset.starter;
  el('show-activity').checked=true;log.classList.remove('hide-activity');
  if(kind==='file'){
    setAttachment(new File(['Workshop field notes\nThe marigold workshop meets in Studio 17.\nBring a pencil and a sketchbook.'],'field-notes.txt',{type:'text/plain'}));
    prompt.value='Which room is the marigold workshop in? Cite the line in my notes.';
  }else if(kind==='think'){
    el('thinking').checked=true;prompt.value='If yesterday was two days before Friday, what day is today?';
  }else{
    el('local-tools').checked=true;wiki.sync();prompt.value='Use the calculator to multiply 48,213 by 7,919.';
  }
  el('chat-form').requestSubmit();
});
function message(role,text){
  el('empty')?.remove();
  const node=document.createElement('div');node.className='message';node.dataset.role=role==='You'?'user':'assistant';
  const label=document.createElement('strong');label.textContent=role;
  const content=document.createTextNode(text);node.append(label,content);log.append(node);
  log.scrollTop=log.scrollHeight;return content;
}
function activity(label,text){
  const details=document.createElement('details');details.className='activity';
  const title=document.createElement('summary');title.textContent=label;
  const body=document.createElement('pre');body.textContent=text;
  details.append(title,body);response.element.before(details);return body;
}
// Keep one chronological entry per actual call. Its compact label stays in
// the transcript when the user hides detailed activity.
function toolEntry(data){
  const key=data.round+':'+data.index;
  let entry=toolEntries.get(key);
  if(!entry){
    const body=activity('','');
    const compact=document.createElement('small');compact.className='tool-receipt';
    body.parentElement.before(compact);
    entry={body,compact,summary:body.previousElementSibling,pending:true,name:data.name};
    toolEntries.set(key,entry);
  }
  return entry;
}
function labelTool(entry,text){
  entry.summary.textContent=text;entry.compact.textContent=text;
}
function recordTool(data){
  const entry=toolEntry(data),label=toolLabels[data.name]??data.name;
  const origin=data.automatic?'Automatic':'Model requested';
  const args=Object.entries(data.args??{}).map(([k,v])=>k+' = '+v).join('\n');
  let outcome;
  if(data.cancelled)outcome='cancelled';
  else if(data.failed)outcome='failed · '+data.result;
  else if(data.name==='search_wikipedia'){
    const n=data.sources?.length??0;
    outcome=(data.args?.editions?data.args.editions+' · ':'')+(n?n+' matching article'+(n===1?'':'s'):'no matching articles');
  }else outcome=String(data.result).split('\n')[0];
  const short=outcome.length>112?outcome.slice(0,111)+'…':outcome;
  labelTool(entry,label+' · '+short+' · '+origin);
  entry.body.textContent=args+'\n\n'+(data.cancelled?'Status':'Result')+'\n'+data.result;
  entry.pending=false;
}
function finishToolLog(stopped){
  for(const entry of toolEntries.values()){
    if(!entry.pending)continue;
    const outcome=stopped?'cancelled':'incomplete';
    labelTool(entry,(toolLabels[entry.name]??entry.name)+' · '+outcome);
    entry.body.textContent='No result was returned.';entry.pending=false;
  }
}
function welcome(){
  el('workspace').hidden=true;el('welcome').hidden=false;el('conversation').hidden=false;el('benchmark').hidden=true;placeArt();
}
function fatal(text){
  pendingSearch?.abort();pendingSearch=null;
  benchmark.error(text);worker?.terminate();worker=null;releaseSaved?.();releaseSaved=null;welcome();state('empty');
  status.textContent=text+' Choose a checkpoint to retry.';
  el('load-error').textContent=status.textContent;el('load-error').hidden=false;
}
function newRequest(){
  pendingSearch?.abort();pendingSearch=null;
  request++;cancelReveal();fromDownload=false;loadPosition=0;transfer?.abort();transfer=null;worker?.terminate();worker=null;releaseSaved?.();releaseSaved=null;
  el('load-error').hidden=true;el('debug').open=false;clear();prompt.value='';welcome();return request;
}
function onWorkerMessage(data,selected){
  if(benchmark.handle(data))return;
  switch(data.type){
    case 'ready':
      benchmark.loaded(selected,data);el('runtime').textContent=[data.adapter.description||data.adapter.vendor,data.engine].filter(Boolean).join(' · ');
      {const readyRequest=request;
        el('transfer-meter').value=1;el('transfer-label').textContent='Model ready';art.change('settle');
        void revealChat(()=>{
          if(request!==readyRequest)return;
          el('welcome').hidden=true;el('workspace').hidden=false;placeArt();
          status.textContent=data.check||'Ready';state('ready');
          if(matchMedia('(pointer:fine)').matches && !document.querySelector('dialog[open]'))prompt.focus({preventScroll:true});
        },placeArt);
      }break;
    case 'status':
      if(phase==='loading')progress(data.text);
      else status.textContent=data.text;
      break;
    case 'thought':{
      if(phase!=='generating')break;
      const follow=log.scrollHeight-log.scrollTop-log.clientHeight<80;
      mark('thinking','Thinking');
      if(!thoughts.has(data.round)){
        const body=activity('Thinking','');body.parentElement.open=el('show-activity').checked;
        const view=createAnswer(body,log);view.element.classList.add('thinking-content');thoughts.set(data.round,view);
      }
      thoughts.get(data.round).update(data.text);status.textContent=el('show-activity').checked?'Thinking…':'Working…';
      if(follow)log.scrollTop=log.scrollHeight;break;
    }
    case 'wikiLookup':{
      searchWiki(data.ids,data.query).then(hits=>data.port.postMessage({hits}),e=>data.port.postMessage({error:e.message})).finally(()=>data.port.close());break;
    }
    case 'toolStart':{
      if(phase!=='generating')break;
      const label=toolLabels[data.name]??data.name;
      if(data.name==='read_document' || data.name==='search_document')mark('reading','Reading file');
      else if(data.name==='search_wikipedia')mark('reading','Reading Wikipedia');
      else mark('tool','Using tool');art.burst(5);
      labelTool(toolEntry(data),label+' · '+(data.automatic?'running on this device…':'preparing call…'));
      status.textContent=el('show-activity').checked?'Calling '+label+'…':'Working…';break;
    }
    case 'tool':{
      if(phase!=='generating' && phase!=='stopping')break;
      const label=toolLabels[data.name]??data.name;
      recordTool(data);
      for(const source of data.sources??[])wikiSources.set(source.number,source);
      status.textContent=el('show-activity').checked?'Used '+label:'Working…';break;
    }
    case 'piece':{
      if(phase==='stopping')break;
      const follow=log.scrollHeight-log.scrollTop-log.clientHeight<80;
      if(data.text)mark('writing','Writing');
      response.append(data.text);count=data.count;status.textContent='Generating · '+count+' tokens';
      if(follow)log.scrollTop=log.scrollHeight;break;
    }
    case 'done':case 'error':{
      finishToolLog(phase==='stopping');
      for(const view of thoughts.values())view.flush();
      response.flush();
      if(response.data.length || response.element.closest('.message')?.querySelector('.activity'))history.push({role:'assistant',content:response.data});
      else{
        response.element.closest('.message').remove();prompt.value=history.pop().content;log.lastElementChild?.remove();
      }
      const toolSummary=Array.from(toolEntries.values(),entry=>entry.summary.textContent+'. ').join('');
      el('chat-announcement').textContent=toolSummary+(response.data?'Whittle replied. '+response.data:data.text??data.reason);
      if(response.element.isConnected){
        const message=response.element.closest('.message');
        if(!toolEntries.size && response.data){
          const note=document.createElement('small');note.className='tool-note';
          note.textContent=el('local-tools').checked?'No tools used':'Local tools off';
          message.append(note);
        }
        if(wikiSources.size){
          const sources=document.createElement('div');sources.className='wiki-sources';sources.setAttribute('aria-label','Retrieved Wikipedia articles');
          const label=document.createElement('small');label.textContent='Read the sources on this device';sources.append(label);
          for(const source of wikiSources.values())sources.append(wiki.citation(source));
          // Link only verified source numbers in this answer. Archive titles and model text stay inert.
          const walker=document.createTreeWalker(response.element,NodeFilter.SHOW_TEXT),nodes=[];
          while(walker.nextNode())if(!walker.currentNode.parentElement.closest('a,button,pre,code'))nodes.push(walker.currentNode);
          for(const node of nodes){
            const fragment=document.createDocumentFragment();let end=0;
            for(const match of node.data.matchAll(/\[(\d+)\]/g)){
              const source=wikiSources.get(Number(match[1]));if(!source)continue;
              fragment.append(node.data.slice(end,match.index),wiki.citation(source,true));end=match.index+match[0].length;
            }
            if(end){fragment.append(node.data.slice(end));node.replaceWith(fragment);}
          }
          message.append(sources);
        }
      }
      status.textContent=phase==='stopping'&&data.type==='done'?'Stopped':
        data.text??(data.reason+(data.count?' · '+data.count+(data.count===1?' token':' tokens'):'')+(data.count&&data.seconds?' · '+(data.count/data.seconds).toFixed(1)+' tok/s':''));
      state('ready');prompt.focus({preventScroll:true});break;
    }
    case 'fatal':fatal(data.text);break;
  }
}
function load(selected,id,verify){
  if(id!==request)return;el('checkpoint').textContent=selected.name;el('runtime').textContent='WebGPU';
  progress('Opening checkpoint…');state('loading');
  try{
    worker=new Worker('./worker.mjs',{type:'module'});
    worker.onerror=e=>{if(id===request)fatal(e.message||'The inference worker failed.');};
    worker.onmessage=({data})=>{if(id===request)onWorkerMessage(data,selected);};
    worker.postMessage({type:'load',file:selected,profile:query.has('profile'),engine:query.get('engine'),verify:verify??query.get('verify')});
  }catch(error){fatal(error.message);}
}
async function refreshCache(){
  cached=await hasCachedCheckpoint();updateStorage(cached);
  el('download').firstChild.textContent=cached?'Open saved model ':'Download model ';
  el('download').lastElementChild.textContent=cached?'→':'↓';
  el('file-info').lastChild.textContent=cached?' Saved on this device':' One-time download';
}
file.onchange=()=>{
  const selected=file.files[0];if(!selected)return;file.value='';
  const id=newRequest();load(selected,id);
};
el('download').onclick=async()=>{
  const id=newRequest(),controller=new AbortController();transfer=controller;state('downloading');progress(cached?'Opening saved checkpoint…':'Starting download…');
  try{
    await inspectDevice();
    if(id!==request)return;
    const release=await holdSavedModel();
    if(id!==request){release();return;}
    releaseSaved=release;
    const selected=await acquireCheckpoint({signal:transfer.signal,onProgress:(label,done,total)=>{
      if(id!==request)return;
      const percent=Math.floor(done*100/total);
      progress(label+' · '+percent+'% · '+(done/1e9).toFixed(2)+' / '+(total/1e9).toFixed(2)+' GB',done/total);
    }});
    if(id!==request)return;
    transfer=null;fromDownload=!cached;void refreshCache();load(selected,id,'whittle-9b');
  }catch(error){if(id===request)fatal(error.message);}
  finally{controller.abort();if(transfer===controller)transfer=null;}
};
el('cancel-load').onclick=()=>{newRequest();state('empty');status.textContent='Cancelled';};
el('change-model').onclick=()=>{newRequest();state('empty');status.textContent='Choose a checkpoint';el('download').focus();};
el('show-activity').onchange=()=>{
  const hidden=!el('show-activity').checked;log.classList.toggle('hide-activity',hidden);
  if(hidden && phase==='generating' && (thoughts.size||toolEntries.size))status.textContent='Working…';
};
el('document-file').onchange=async()=>{
  const chosen=el('document-file').files[0];if(!chosen || phase!=='ready')return;
  const ticket=++attachmentTicket;
  el('document-file').value='';el('attachment-error').hidden=true;
  state('attaching');status.textContent='Reading '+chosen.name+' on this device…';
  try{
    const extracted=await prepareDocument(chosen);
    if(ticket!==attachmentTicket)return;
    setAttachment(extracted);status.textContent='Document ready';
  }catch(error){
    if(ticket!==attachmentTicket)return;
    el('attachment-error').textContent=error.message;el('attachment-error').hidden=false;status.textContent='Could not read document';
  }finally{if(ticket===attachmentTicket){state('ready');prompt.focus({preventScroll:true});}}
};
el('local-tools').addEventListener('change',()=>{
  if(attachment)el('document-hint').textContent=attachment.file.name+(el('local-tools').checked?' · read locally with each message':' · file access off');
});
el('remove-document').onclick=forgetDocument;
reset.onclick=()=>{worker.postMessage({type:'reset'});clear();prompt.value='';status.textContent='Ready';state('ready');prompt.focus();};
el('chat-form').onsubmit=async e=>{
  e.preventDefault();
  if(phase==='generating'){
    state('stopping');status.textContent='Stopping…';
    if(pendingSearch)pendingSearch.abort();
    else worker.postMessage({type:'stop',shown:{count,text:response.data}});
    return;
  }
  const text=prompt.value.trim();if(phase!=='ready'||!text)return;
  // Capture the same edition IDs displayed in the composer before changing UI state.
  const settings={config:getChatSettings(),thinking:el('thinking').checked,tools:el('local-tools').checked};
  const ids=settings.tools?wiki.selected():[];
  el('chat-announcement').textContent='Whittle is responding on your device.';
  history.push({role:'user',content:text});message('You',text);response=createAnswer(message('Whittle',''),log);
  prompt.value='';count=0;wikiSources.clear();thoughts.clear();toolEntries.clear();state('generating');
  const turn={type:'generate',messages:history,attachment:settings.tools?attachment:null,settings};
  if(!ids.length){worker.postMessage(turn);return;}

  const controller=new AbortController();pendingSearch=controller;
  const editions=ids.map(id=>packs.find(p=>p.id===id).title).join(' + ');
  const call={round:-1,index:1,name:'search_wikipedia',automatic:true,args:{editions,query:text}};
  onWorkerMessage({type:'toolStart',...call});
  try{
    const hits=await searchWiki(ids,text,controller.signal);
    controller.signal.throwIfAborted();
    const sources=hits.map((hit,index)=>({...hit,number:index+1}));
    const result=wikipediaResult(sources);
    onWorkerMessage({type:'tool',...call,result,sources});
    // Put actual retrieved text in the ordinary message payload as well. Every
    // decoder, including a worker already cached in an older tab, receives it.
    turn.messages=[...history.slice(0,-1),{role:'user',content:withWikipediaEvidence(text,result)}];
    turn.wiki={ids,question:text,sources};worker.postMessage(turn);
  }catch(error){
    if(pendingSearch!==controller)return;
    const stopped=controller.signal.aborted;
    const result=stopped?'Wikipedia search cancelled.':error.message;
    recordTool({...call,cancelled:stopped,failed:!stopped,result});
    history.pop();prompt.value=text;status.textContent=stopped?'Stopped':'Search failed. You can retry this question.';
    el('chat-announcement').textContent=stopped?result:'Wikipedia search failed. '+result;state('ready');prompt.focus({preventScroll:true});
  }finally{
    controller.abort();
    if(pendingSearch===controller)pendingSearch=null;
  }
};
prompt.oninput=()=>state(phase);
prompt.onkeydown=e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing){e.preventDefault();el('chat-form').requestSubmit();}};
for(const link of document.querySelectorAll('[data-link]')){
  link.onclick=e=>{e.preventDefault();el('release-link-name').textContent=link.dataset.link;el('release-dialog').showModal();};
}
el('close-dialog').onclick=()=>el('release-dialog').close();
const privacyDialog=el('privacy-dialog');
for(const button of document.querySelectorAll('[data-privacy]')){
  button.onclick=()=>privacyDialog.showModal();
}
el('close-privacy').onclick=()=>privacyDialog.close();
function openLinkedGuide(){
  if(location.hash==='#privacy' && !privacyDialog.open)privacyDialog.showModal();
}
window.addEventListener('hashchange',openLinkedGuide);
openLinkedGuide();
clear();state('empty');void refreshCache();
