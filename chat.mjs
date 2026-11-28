import {installBenchmark} from './bench/panel.mjs';
import {acquireCheckpoint,hasCachedCheckpoint,holdSavedModel} from './src/runtime/checkpoint.mjs';
import {createSculpture} from './src/ui/pixel-art.mjs';
import {revealChat,transferPosition,cancelReveal,artInFlight} from './src/ui/release-view.mjs';
import {createAnswer} from './src/chat/markdown-view.mjs';
import {installChatSettings} from './src/chat/settings-panel.mjs';
import {inspectDevice} from './src/runtime/device.mjs';
import {installLocalSetup} from './src/ui/local-setup.mjs';
import {recordIndex} from './src/documents/document-sources.mjs';
import {installDocuments} from './src/documents/document-workspace.mjs';
import {installInspector} from './src/chat/inference-inspector.mjs';
import {installWikiLibrary} from './src/wikipedia/wikipedia-panel.mjs';
import {searchWiki,packs,wikipediaIntent} from './src/wikipedia/wikipedia.mjs';
import {toolLabels,wikipediaResult,withWikipediaEvidence} from './src/chat/chat-tools.mjs';
import {hostConfig} from './src/runtime/host-config.mjs';
const el=id=>document.getElementById(id);
// A hosting page that found this device can't run the model says so in its own words
// (host-config.mjs `unavailable`): the download and file controls stay off.
// Inside a host page the brand is the page's (style.css .is-hosted).
if(hostConfig.hosted)document.querySelector('.masthead')?.classList.add('is-hosted');
if(hostConfig.unavailable){
  el('welcome').classList.add('unavailable');
  el('file').setAttribute('aria-disabled','true');
}
// A hosting page can leave offline Wikipedia out (host-config.mjs): hide its entry
// points, including the ones in templates the chat clones later.
if(hostConfig.wikipedia===false){
  const hide=root=>root.querySelectorAll('[data-wikipedia],.wiki-starter-hint').forEach(node=>{node.hidden=true;});
  hide(document);for(const template of document.querySelectorAll('template'))hide(template.content);
}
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
new MutationObserver(()=>{
  if(!el('benchmark').hidden&&el('source-reader').open)el('source-reader').close();
  placeArt();
}).observe(el('benchmark'),{attributes:true,attributeFilter:['hidden']});
document.addEventListener('pointerdown',()=>art.burst(6),{passive:true});
document.addEventListener('keydown',e=>{if(!e.repeat)art.burst(2,true);},{passive:true});
const query=new URLSearchParams(location.search);
// ?seed=N makes replies reproducible: reply i of this page samples with seed N+i. Without
// it, the worker draws a fresh seed for every reply.
const seedBase=/^\d+$/.test(query.get('seed')??'')?Number(query.get('seed')):null;
// ?today=YYYY-MM-DD fixes the date the system prompt gives, so a test repeats on any day.
const today=/^\d{4}-\d\d-\d\d$/.test(query.get('today')??'')?query.get('today'):undefined;
let replyIndex=0;
const replySeed=()=>seedBase===null?undefined:((seedBase+replyIndex++)>>>0)||1;
let worker,phase='empty',history=[],response,count=0,request=0,transfer,thoughts=new Map(),toolEntries=new Map();
let cached=false,turnDocuments=null,fromDownload=false,loadPosition=0;
const updateStorage=installLocalSetup(refreshCache);
let releaseSaved,workerReadsFiles=false;
const docs=installDocuments({ready:()=>phase==='ready',enableTools(){el('local-tools').checked=true;wiki.sync();},
  changed(busy){state(busy?'attaching':'ready');status.textContent=busy?'Reading files on this device…':'Files ready';}});
const inspector=installInspector();
function mark(stage,label){
  if(el('mark-label').textContent!==label)el('mark-label').textContent=label;
  art.change(stage);
}
const benchmark=installBenchmark({getWorker:()=>worker,lock:busy=>state(busy?'benchmark':worker?'ready':'empty')});
window.whittleBenchmark=benchmark;
function state(value){
  const changed=phase!==value;phase=value;
  if(changed)document.dispatchEvent(new CustomEvent('whittle:state',{detail:{phase:value}}));
  status.setAttribute('aria-live',value==='generating'||value==='stopping'?'off':'polite');
  const ready=value==='ready',loading=value==='loading'||value==='downloading',busy=!ready&&value!=='empty';
  el('bench-open').disabled=!ready;el('change-model').disabled=busy;
  const unavailable=!!hostConfig.unavailable;
  file.disabled=busy||unavailable;el('download').disabled=busy||unavailable;el('document-file').disabled=!ready;if(changed)docs.sync();
  el('settings-open').disabled=busy;el('thinking').disabled=busy;el('local-tools').disabled=busy;
  prompt.disabled=!ready;if(changed)wiki.sync();reset.disabled=!ready||(!history.length&&!docs.size);
  submit.disabled=ready?!prompt.value.trim():value!=='generating';
  submit.textContent=value==='generating'||value==='stopping'?'Stop':'Send';
  el('transfer').hidden=!loading;el('welcome').classList.toggle('acquiring',loading);
  if(['generating','stopping','ready','attaching'].includes(value)){
    const [stage,label]=({generating:['generating','Reading prompt'],stopping:['ready','Stopping'],ready:['ready','Ready'],attaching:['reading','Reading file']})[value];mark(stage,label);return;
  }
  art.change(({empty:'idle',downloading:'download',loading:'loading',ready:'ready',generating:'generating',benchmark:'benchmark'})[value]??'idle');
}
function progress(label,fraction=null){
  document.dispatchEvent(new CustomEvent('whittle:progress',{detail:{label,fraction}}));
  status.textContent=label;el('transfer-label').textContent=label;
  art.change(label.startsWith('Verifying')?'verify':label.startsWith('Downloading')?'download':'loading',fraction);
  const meter=el('transfer-meter');
  loadPosition=transferPosition(label,fraction,fromDownload,loadPosition);
  // While a percentage is shown, the bar says the same; otherwise the overall journey.
  meter.value=fraction??loadPosition;meter.setAttribute('aria-valuetext',label);
}
// Says what happened where the change isn't otherwise visible (a cancelled download).
const announcer=document.createElement('p');
announcer.setAttribute('role','status');announcer.className='visually-hidden';
el('welcome').append(announcer);
function announce(text){announcer.textContent='';setTimeout(()=>{announcer.textContent=text;},50);}
function showChatOptions(open){
  el('chat-options').hidden=!open;
  el('options-toggle').setAttribute('aria-expanded',String(open));
}
el('options-toggle').onclick=()=>showChatOptions(el('chat-options').hidden);
function clear(){
  showChatOptions(false);
  el('chat-announcement').textContent='';history=[];turnDocuments=null;wikiSources.clear();docs.clear();inspector.clear();thoughts.clear();toolEntries.clear();log.replaceChildren();
  log.append(el('starter-template').content.cloneNode(true));wiki.sync();
}
log.addEventListener('click',event=>{
  const button=event.target.closest('[data-starter]');
  if(!button || phase!=='ready')return;
  const kind=button.dataset.starter;
  el('show-activity').checked=true;log.classList.remove('hide-activity');
  if(kind==='file'){
    docs.addSample('field-notes.txt','Workshop field notes\nThe marigold workshop meets in Studio 17.\nBring a pencil and a sketchbook.');
    prompt.value='Which room is the marigold workshop in? Cite the line in my notes.';
  }else if(kind==='think'){
    el('thinking').checked=true;prompt.value='If a meeting is two days after Tuesday, what day is the meeting?';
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
  entry.failed=data.failed||data.cancelled;entry.pending=false;
}
function finishToolLog(stopped){
  for(const entry of toolEntries.values()){
    if(!entry.pending)continue;
    entry.failed=true;const outcome=stopped?'cancelled':'incomplete';
    labelTool(entry,(toolLabels[entry.name]??entry.name)+' · '+outcome);
    entry.body.textContent='No result was returned.';entry.pending=false;
  }
  if(stopped||toolEntries.size<2||!turnDocuments?.versions.size)return;
  const entries=[...toolEntries.values()];
  if(entries.some(e=>e.failed))return;
  const reads=entries.filter(e=>e.name==='read_document').length;
  if(!reads)return;
  const summary=document.createElement('summary'),group=document.createElement('details');
  group.className='tool-group';
  summary.textContent=['Read '+reads+' '+(reads===1?'file':'files'),
    ...new Set(entries.filter(e=>e.name!=='read_document').map(e=>toolLabels[e.name]??e.name))].join(' · ');
  group.append(summary);
  entries[0].compact.before(group);
  for(const e of entries){
    const details=e.body.parentElement;
    if(details.open||details.contains(document.activeElement))group.open=true;
    group.append(e.compact,details);
  }
}
function linkSources(root){
  if(!wikiSources.size&&!turnDocuments?.versions.size)return;
  const walker=document.createTreeWalker(root,NodeFilter.SHOW_TEXT),nodes=[];
  while(walker.nextNode())if(!walker.currentNode.parentElement.closest('a,button,pre,code'))nodes.push(walker.currentNode);
  for(const node of nodes){
    const fragment=document.createDocumentFragment();let end=0;
    // Models sometimes put a tool label beside document markers in one bracket, or
    // name them ("[Source: D1:2]"). Only complete document references proceed to the
    // per-turn allowlist below.
    const marker=/^D\d+(?:V\d+)?:\d+$/i;
    const text=node.data.replace(/\[\s*(?:sources?|citations?|refs?)\s*:\s*([^\[\]\n]+)\]/gi,(original,list)=>{
      const items=list.trim().split(/\s*[,;]\s*/);
      return items.every(item=>marker.test(item))?items.map(item=>'['+item+']').join(', '):original;
    }).replace(/\[([^\[\]\n]+,[^\[\]\n]+)\]/g,(original,list)=>{
      const items=list.split(/\s*,\s*/);
      if(!items.some(item=>marker.test(item)))return original;
      return items.map(item=>marker.test(item)?'['+item+']':item).join(', ');
    });
    for(const match of text.matchAll(/\[(?:(D\d+(?:V\d+)?):)?(\d+)(?:\s*[-–]\s*(?:(D\d+(?:V\d+)?):)?(\d+))?\]/gi)){
      const number=Number(match[2]),key=match[1]?.toUpperCase();
      const last=match[4]?Number(match[4]):number;
      if(match[4]&&(!key||match[3]&&match[3].toUpperCase()!==key||last<number))continue;
      const doc=key&&turnDocuments?.allowed.get(key+':'+number);
      if(doc&&last!==number){
        const start=recordIndex(doc,number),end=recordIndex(doc,last);
        if(end<start||end-start+1>turnDocuments.allowed.size)continue;
        let complete=true;
        for(let i=start;i<=end;i++)if(!turnDocuments.allowed.has(key+':'+doc.records[i].number)){complete=false;break;}
        if(!complete)continue;
      }
      const source=!key&&wikiSources.get(number);
      const link=doc?docs.citation(doc,number,last,turnDocuments.excerpts.get(key+':'+number)):source?wiki.citation(source,true):null;
      if(!link)continue;
      fragment.append(text.slice(end,match.index),link);end=match.index+match[0].length;
    }
    if(end){fragment.append(text.slice(end));node.replaceWith(fragment);}
  }
}
function welcome(){
  el('workspace').hidden=true;el('welcome').hidden=false;el('conversation').hidden=false;el('benchmark').hidden=true;placeArt();
}
function fatal(text){
  pendingSearch?.abort();pendingSearch=null;
  benchmark.error(text);worker?.terminate();worker=null;releaseSaved?.();releaseSaved=null;welcome();state('empty');
  status.textContent=text;
  el('load-error').textContent=text;el('load-error').hidden=false;
  el('download').focus({preventScroll:true});
  document.dispatchEvent(new CustomEvent('whittle:error',{detail:{message:text}}));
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
      workerReadsFiles=data.readsAttachedFiles===true;
      benchmark.loaded(selected,data);el('runtime').textContent=[data.adapter.description||data.adapter.vendor,data.engine].filter(Boolean).join(' · ');
      {const readyRequest=request;
        el('transfer-meter').value=1;el('transfer-label').textContent='Model ready';art.change('settle');
        void revealChat(()=>{
          if(request!==readyRequest)return;
          el('welcome').hidden=true;el('workspace').hidden=false;placeArt();
          el('gpu-check').textContent=data.check||'Ready';status.textContent='';state('ready');if(location.hash==='#challenge')docs.startChallenge();
          if(location.hash!=='#challenge'&&matchMedia('(pointer:fine)').matches && !document.querySelector('dialog[open]'))prompt.focus({preventScroll:true});
        },placeArt);
      }break;
    case 'documentHits':
      for(const hit of data.hits)docs.received(turnDocuments,hit.key,hit.passages);break;
    case 'contextWindow':inspector.context(data.omitted);break;
    case 'seed':if(response)response.element.dataset.seed=data.seed;break;
    case 'promptTrace':inspector.prefilled(data);break;
    case 'decoderTrace':inspector.decoder(data);break;
    case 'status':
      if(phase==='generating')inspector.progress(data.text);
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
      const follow=log.scrollHeight-log.scrollTop-log.clientHeight<80;
      labelTool(toolEntry(data),label+' · '+(data.automatic?'running on this device…':'preparing call…'));
      if(follow)log.scrollTop=log.scrollHeight;
      status.textContent=el('show-activity').checked?'Calling '+label+'…':'Working…';break;
    }
    case 'tool':{
      if(phase!=='generating' && phase!=='stopping')break;
      const label=toolLabels[data.name]??data.name;
      const follow=log.scrollHeight-log.scrollTop-log.clientHeight<80;
      recordTool(data);if(follow)log.scrollTop=log.scrollHeight;
      for(const source of data.sources??[])wikiSources.set(source.number,source);
      status.textContent=el('show-activity').checked?'Used '+label:'Working…';break;
    }
    case 'answerRevision':response.update(data.text);response.flush();break;
    case 'piece':{
      if(phase==='stopping')break;
      const follow=log.scrollHeight-log.scrollTop-log.clientHeight<80;
      if(data.text)mark('writing','Writing');
      response.append(data.text);inspector.piece(response.element);count=data.count;status.textContent='Generating · '+count+' tokens';
      if(follow)log.scrollTop=log.scrollHeight;break;
    }
    case 'done':case 'error':{
      inspector.finish(data);
      finishToolLog(phase==='stopping');
      for(const view of thoughts.values())view.flush();
      response.flush();
      if(response.data.length)history.push({role:'assistant',content:response.data});
      else{
        const draft=history.pop()?.content??'';
        if(!prompt.value.trim())prompt.value=draft;
        const message=response.element.closest('.message');
        if(message.querySelector('.activity')){
          const note=document.createElement('small');note.className='tool-note';
          note.textContent=data.type==='error'?'Reply failed · '+data.text:phase==='stopping'?'Stopped before an answer.':'The model returned no answer.';
          message.append(note);
        }else{message.remove();log.lastElementChild?.remove();}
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
          message.append(sources);
        }
        linkSources(response.element);
        if(turnDocuments?.allowed.size){
          docs.linkQuotedLines(response.element,turnDocuments);
          (message.querySelector('.tool-group')??message).append(docs.evidenceList(turnDocuments));
        }
        if(response.data)message.append(inspector.replyButton());
      }
      status.textContent=phase==='stopping'&&data.type==='done'?'Stopped':
        data.text??(data.reason+(data.count?' · '+data.count+(data.count===1?' token':' tokens'):'')+(data.count&&data.seconds?' · '+(data.count/data.seconds).toFixed(1)+' tok/s':''));
      state('ready');if(!document.querySelector('dialog[open]'))prompt.focus({preventScroll:true});break;
    }
    case 'fatal':fatal(data.text);break;
  }
}
function load(selected,id,verify){
  if(id!==request)return;el('checkpoint').textContent=selected.name;el('runtime').textContent='WebGPU';
  progress('Opening checkpoint…');state('loading');
  try{
    workerReadsFiles=false;
    worker=new Worker('./worker.mjs?v=release-8',{type:'module'});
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
  el('cancel-load').focus({preventScroll:true});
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
el('cancel-load').onclick=()=>{
  newRequest();state('empty');status.textContent='Download cancelled';
  el('download').focus({preventScroll:true});announce('Download cancelled. Download again to continue from where it stopped.');
};
el('change-model').onclick=()=>{newRequest();state('empty');status.textContent='Choose a checkpoint';el('download').focus();};
el('show-activity').onchange=()=>{
  const hidden=!el('show-activity').checked;log.classList.toggle('hide-activity',hidden);
  if(hidden && phase==='generating' && (thoughts.size||toolEntries.size))status.textContent='Working…';
};
el('local-tools').addEventListener('change',docs.sync);
el('privacy-challenge').onclick=()=>{el('privacy-dialog').close();if(location.hash==='#challenge'&&phase==='ready')docs.startChallenge();};
window.addEventListener('hashchange',()=>{if(location.hash==='#challenge'&&phase==='ready')docs.startChallenge();});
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
  showChatOptions(false);
  const submittedAt=performance.now();
  // Capture the same edition IDs displayed in the composer before changing UI state.
  const settings={config:getChatSettings(),thinking:el('thinking').checked,tools:el('local-tools').checked,seed:replySeed(),today};
  const fileReference=/\b(?:in|from|using|use|read|search|cite|quote|check|summari[sz]e|according to|based on)\s+(?:my|our|the attached|the uploaded)\s+(?:local\s+)?(?:notes?|files?|documents?|spreadsheets?|attachments?)\b/i.test(text);
  const inlineSource=/[\n\r:"“`]/.test(text);
  if(!history.length&&fileReference&&!inlineSource&&(!docs.size||!settings.tools)){
    if(docs.size){
      showChatOptions(true);status.textContent='Turn on Local tools and send again to read your attached files.';el('local-tools').focus();
    }else{
      status.textContent='Attach the notes or paste the relevant passage, then send your question.';el('attach-open').focus();
    }
    return;
  }
  if(!settings.tools&&/^(?:please\s+)?(?:use|call)\s+(?:the\s+)?(?:calculator|clock|current_time|word_count)\b/i.test(text)){
    showChatOptions(true);status.textContent='Turn on Local tools and send again to use this tool.';el('local-tools').focus();return;
  }
  const intent=wikipediaIntent(text);
  const ids=settings.tools&&intent!=='off'?wiki.selected():[];
  turnDocuments=settings.tools?docs.snapshot(text):null;
  if(turnDocuments?.versions.size&&!workerReadsFiles){
    status.textContent='This cached runtime cannot read attachments. Close all Whittle tabs and reopen the demo to load the update.';
    return;
  }
  el('chat-announcement').textContent='Whittle is responding on your device.';
  docs.dismissQuestions();
  history.push({role:'user',content:text});message('You',text);response=createAnswer(message('Whittle',''),log,linkSources);
  prompt.value='';count=0;wikiSources.clear();thoughts.clear();toolEntries.clear();state('generating');
  inspector.start(text,response.element,submittedAt);
  const turn={type:'generate',messages:history,documents:turnDocuments?.payload,settings};
  // File turns start with their own evidence. The model can still request an
  // article from the selected editions when the question calls for one.
  if(turnDocuments?.versions.size||!ids.length){worker.postMessage({...turn,wikiIds:ids});return;}

  const explicit=intent==='explicit'||wiki.requested(text);
  if(intent==='chat'&&!explicit){
    // A selected edition is available if the model needs an outside fact.
    worker.postMessage({...turn,wiki:{ids,question:text}});return;
  }

  const controller=new AbortController();pendingSearch=controller;
  const editions=ids.map(id=>packs.find(p=>p.id===id).title).join(' + ');
  const call={round:-1,index:1,name:'search_wikipedia',automatic:true,args:{editions,query:text}};
  onWorkerMessage({type:'toolStart',...call});
  try{
    const hits=await searchWiki(ids,text,controller.signal);
    controller.signal.throwIfAborted();
    const relevant=explicit?hits:hits.filter(hit=>hit.matchesSubject);
    const sources=relevant.map((hit,index)=>({...hit,number:index+1}));
    const result=wikipediaResult(sources);
    onWorkerMessage({type:'tool',...call,result,sources});
    // Put actual retrieved text in the ordinary message payload as well. Every
    // decoder, including a worker already cached in an older tab, receives it.
    if(sources.length||explicit)turn.messages=[...history.slice(0,-1),{role:'user',content:withWikipediaEvidence(text,result)}];
    turn.wiki={ids,question:text,sources};worker.postMessage(turn);
  }catch(error){
    if(pendingSearch!==controller)return;
    const stopped=controller.signal.aborted;
    const result=stopped?'Wikipedia search cancelled.':error.message;
    recordTool({...call,cancelled:stopped,failed:!stopped,result});
    inspector.finish({reason:stopped?'Stopped':'Search failed'});history.pop();if(!prompt.value.trim())prompt.value=text;status.textContent=stopped?'Stopped':'Search failed. You can retry this question.';
    el('chat-announcement').textContent=stopped?result:'Wikipedia search failed. '+result;state('ready');prompt.focus({preventScroll:true});
  }finally{
    controller.abort();
    if(pendingSearch===controller)pendingSearch=null;
  }
};
prompt.oninput=()=>state(phase);
prompt.onkeydown=e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing){e.preventDefault();el('chat-form').requestSubmit();}};
// The release and native-runtime links go where the hosting page says
// (hostConfig.links: { release, ios, macos }); a link without a URL isn't shown.
for(const link of document.querySelectorAll('#more [data-link]')){
  const url=hostConfig.links?.[link.getAttribute('href').slice(1)];
  if(url){link.href=url;link.target='_blank';link.rel='noopener noreferrer';}
  else link.hidden=true;
}
for(const group of document.querySelectorAll('#more .footer-release,#more .footer-native')){
  group.hidden=![...group.querySelectorAll('a')].some(link=>!link.hidden);
}
el('more').hidden=[...el('more').children].every(group=>group.hidden);
el('close-dialog').onclick=()=>el('release-dialog').close();
const privacyDialog=el('privacy-dialog');
for(const button of document.querySelectorAll('[data-privacy]')){
  button.onclick=()=>privacyDialog.showModal();
}
el('close-privacy').onclick=()=>privacyDialog.close();
function openLinkedGuide(){
  el('challenge-landing').hidden=location.hash!=='#challenge';
  if(location.hash==='#privacy' && !privacyDialog.open)privacyDialog.showModal();
}
window.addEventListener('hashchange',openLinkedGuide);
openLinkedGuide();
clear();state('empty');void refreshCache();

// For a page that hosts the app: load a model file it has already
// downloaded and checked. The page follows along through the whittle:state,
// whittle:progress and whittle:error events on document.
export function loadFile(selected){const id=newRequest();load(selected,id,'whittle-9b');}
