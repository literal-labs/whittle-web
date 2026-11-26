import {packs,searchWiki,openWikiArticle,indexWikiPack,removeWikiIndex} from './wikipedia.mjs';
import {acquireCheckpoint,hasCachedCheckpoint,removeSavedModel} from '../runtime/checkpoint.mjs';
const el=id=>document.getElementById(id);
function element(tag,text,cls){const node=document.createElement(tag);node.textContent=text;if(cls)node.className=cls;return node;}
function action(label,handler,cls='quiet'){const button=element('button',label,cls);button.type='button';button.onclick=handler;return button;}
function external(label,href){const link=element('a',label);link.href=href;link.target='_blank';link.rel='noopener noreferrer';return link;}

export function installWikiLibrary(){
  const library=el('wiki-library'),article=el('wiki-article'),rows=new Map();
  const channel=typeof BroadcastChannel==='function'?new BroadcastChannel('whittle-wikipedia'):null;
  let articleTurn=0,searchTurn=0,activeIds=[],requestedDraft='';
  const examples={
    physics:{query:'Total internal reflection',question:'What is total internal reflection?'},
    top:{query:'Jane Austen',question:'Who was Jane Austen?'}
  };
  function selected(){return packs.filter(p=>rows.get(p.id)?.saved&&rows.get(p.id).enabled).map(p=>p.id);}
  function inChat(){return !el('workspace').hidden&&!el('conversation').hidden&&!document.documentElement.dataset.previewScene;}
  function sync(){
    const saved=packs.filter(p=>rows.get(p.id)?.saved);
    const active=saved.filter(p=>rows.get(p.id).enabled&&el('local-tools').checked);
    activeIds=active.map(p=>p.id);
    const downloading=packs.find(p=>rows.get(p.id)?.controller);
    const button=el('wiki-source-button');
    button.textContent=downloading?(rows.get(downloading.id).saved?'Indexing ':'Downloading ')+downloading.title+'…':active.length?'Wikipedia · '+active.map(p=>p.title).join(' + '):saved.length?'Wikipedia · off':'Add Wikipedia';
    button.classList.toggle('source-active',!!active.length);
    const starter=el('log').querySelector('[data-wiki-starter]');
    if(starter){
      const quick=active[0]&&inChat()&&!el('prompt').value.trim()&&!el('prompt').disabled;
      starter.querySelector('strong').textContent=quick?examples[active[0].id].question:'Ask Wikipedia';
      starter.querySelector('span').textContent=quick?'Ask your saved '+active[0].title+' edition.':saved.length?'Choose a saved edition for this chat.':'Download an edition for answers with sources.';
      if(quick)starter.removeAttribute('aria-haspopup');else starter.setAttribute('aria-haspopup','dialog');
    }
    el('wiki-search-wrap').hidden=!saved.length;
    el('wiki-query').disabled=!saved.length;
    el('wiki-intro').textContent=inChat()
      ? (active.length?(el('source-chips').childElementCount?'Whittle reads your attached files first. You can also ask it to search these editions.':'Whittle can look up topics here. To request a search, say “use Wikipedia” in your message.'):saved.length?'Choose a question, or select an edition to use with your own messages.':'Download an edition to ask questions and read the articles behind each answer.')
      : (saved.length?'Search the articles saved on this device.':'Download an edition to read offline and use it in your next chat.');
    library.querySelector('[data-close]').textContent=inChat()?'Back to chat':'Close';
    for(const pack of packs){
      const row=rows.get(pack.id);if(!row)continue;
      const busy=!!row.controller;
      row.box.dataset.saved=String(row.saved);row.box.dataset.busy=String(busy);row.use.checked=row.enabled&&(!inChat()||el('local-tools').checked);
      row.options.hidden=!row.saved||busy;row.keep.hidden=!row.confirmRemove;
      row.choice.hidden=!row.saved;row.remove.hidden=!row.saved||busy;row.transfer.hidden=!busy;
      row.primary.textContent=busy?(row.saved?'Cancel indexing':'Cancel download'):!row.saved?(inChat()?'Download & use':'Download')+' · '+Math.round(pack.bytes/1e6)+' MB':
        !inChat()?'Find “'+examples[pack.id].query+'”':el('prompt').value.trim()?'Use with my draft':'Ask “'+examples[pack.id].question+'”';
      row.primary.disabled=row.saved&&inChat()&&el('prompt').disabled;
      row.primary.title=busy?'Cancel '+pack.title+(row.saved?' indexing':' download'):row.primary.textContent;
    }
  }
  async function refresh(){
    await Promise.all(packs.map(async pack=>{
      const row=rows.get(pack.id);
      const saved=await hasCachedCheckpoint(pack);
      if(!row.controller)row.saved=saved;
    }));
    sync();
  }
  function invalidate(){searchTurn++;el('wiki-results').replaceChildren();el('wiki-search-status').textContent='';}
  function usePack(pack,value){
    rows.get(pack.id).enabled=value;
    try{localStorage.setItem('wiki-use-'+pack.id,value?'yes':'no');}catch{}
    if(value&&!el('local-tools').checked){el('local-tools').checked=true;el('local-tools').dispatchEvent(new Event('change'));}
    sync();
  }
  for(const pack of packs){
    const box=element('section','','wiki-pack');box.dataset.pack=pack.id;
    const actions=element('div','','wiki-actions'),note=element('span','','wiki-note'),meter=element('progress','');
    const transfer=element('div','','wiki-transfer'),percent=element('span','');percent.setAttribute('aria-hidden','true');transfer.append(meter,percent);
    note.setAttribute('role','status');meter.max=1;meter.setAttribute('aria-label',pack.title+' transfer');
    const use=document.createElement('input');use.type='checkbox';
    try{use.checked=localStorage.getItem('wiki-use-'+pack.id)==='yes';}catch{}
    use.onchange=()=>usePack(pack,use.checked);
    const choice=element('label','Use in chat');choice.prepend(use);use.setAttribute('aria-label','Use '+pack.title+' in chat');
    const options=element('div','','wiki-options');
    const row={box,options,enabled:use.checked,saved:false,use,choice,note,transfer,controller:null,confirmRemove:false};rows.set(pack.id,row);
    row.install=async source=>{
      if(row.controller)return;
      const controller=new AbortController();row.controller=controller;meter.value=0;percent.textContent='0%';note.textContent='Preparing…';sync();
      try{
        await acquireCheckpoint({release:pack,source,signal:controller.signal,onProgress:(label,done,total)=>{
          meter.value=done/total;percent.textContent=Math.floor(done*100/total)+'%';
          const phase=(source&&label==='Downloading'?'Importing':label)+'…';
          if(note.textContent!==phase)note.textContent=phase;
        }});
        row.saved=true;usePack(pack,true);channel?.postMessage('refresh');
        // Index the articles for full-text search. The pack is usable meanwhile (title search),
        // and a cancelled or failed build is retried by the next search.
        note.textContent='Indexing for search…';meter.value=0;percent.textContent='0%';
        try{
          await indexWikiPack(pack,{signal:controller.signal,onProgress:(done,total)=>{meter.value=done/total;percent.textContent=Math.floor(done*100/total)+'%';}});
          note.textContent='Saved on this device.';
        }catch{note.textContent=controller.signal.aborted?'Saved. Indexing will resume on your next search.':'Saved on this device. Search matches titles until indexing succeeds.';}
      }catch(e){note.textContent=controller.signal.aborted?'Download cancelled.':e.message;}
      finally{row.controller=null;sync();}
    };
    row.primary=action('',()=>{
      if(row.controller){row.controller.abort();return;}
      if(!row.saved){void row.install();return;}
      if(!inChat()){
        el('wiki-query').value=examples[pack.id].query;el('wiki-search').requestSubmit();el('wiki-query').focus();return;
      }
      usePack(pack,true);library.close();const prompt=el('prompt');
      prompt.focus();
      requestedDraft=prompt.value.trim();
      if(!requestedDraft){prompt.value=examples[pack.id].question;el('chat-form').requestSubmit();}
    },'wiki-primary');
    row.remove=action('Remove',async()=>{
      if(!row.confirmRemove){
        row.confirmRemove=true;row.remove.textContent='Remove download';row.remove.setAttribute('aria-label','Confirm removal of '+pack.title);
        note.textContent='Remove '+pack.title+' from this device?';sync();row.keep.focus();return;
      }
      row.remove.disabled=true;
      try{await removeSavedModel(pack);await removeWikiIndex(pack);row.saved=false;usePack(pack,false);note.textContent='Removed from this device.';invalidate();channel?.postMessage('refresh');row.primary.focus();}
      catch(e){note.textContent=e.message;}finally{row.remove.disabled=false;resetRemove();sync();}
    },'text-button');row.remove.setAttribute('aria-label','Remove '+pack.title+' from this device');
    function resetRemove(){
      row.confirmRemove=false;row.remove.textContent='Remove';row.remove.setAttribute('aria-label','Remove '+pack.title+' from this device');
    }
    row.keep=action('Keep edition',()=>{resetRemove();note.textContent='';sync();row.remove.focus();},'quiet');
    row.resetRemove=()=>{if(row.confirmRemove){resetRemove();note.textContent='';}};
    actions.append(row.primary);options.append(choice,row.remove,row.keep);
    box.append(element('h3',pack.title),element('p',pack.description),element('small',pack.count.toLocaleString()+' articles · '+pack.edition),actions,transfer,note,options);
    el('wiki-packs').append(box);
  }
  el('wiki-import').onclick=()=>el('wiki-import-file').click();
  el('wiki-import-file').onchange=()=>{
    const input=el('wiki-import-file'),file=input.files[0];input.value='';if(!file)return;
    const pack=packs.find(p=>p.bytes===file.size);
    el('wiki-import-note').textContent=!pack?'Choose the Physics or Top articles edition shown above.':rows.get(pack.id).saved?'This edition is already saved.':'';
    if(pack&&!rows.get(pack.id).saved)void rows.get(pack.id).install(file);
  };
  async function showArticle(source){
    const turn=++articleTurn;
    el('article-title').textContent=source.title;el('article-edition').textContent=source.packTitle+' · '+source.edition;
    el('article-body').textContent='Reading from your saved edition…';el('article-credit').replaceChildren();if(!article.open)article.showModal();article.scrollTop=0;
    try{
      const data=await openWikiArticle(source);if(turn!==articleTurn)return;
      el('article-body').replaceChildren(...data.paragraphs.map(p=>element('p',p)));
      if(!data.paragraphs.length)el('article-body').textContent='This entry has no article text.';
      el('article-credit').append('Wikipedia contributors · Plain-text edition from Kiwix. ',external('Original article (online)',data.original),' · ',external('CC BY-SA 4.0','https://creativecommons.org/licenses/by-sa/4.0/'));
    }catch(e){if(turn===articleTurn)el('article-body').textContent=e.message;}
  }
  article.onclose=()=>articleTurn++;
  library.onclose=()=>{for(const row of rows.values())row.resetRemove();};
  function citation(source,inline=false){
    const label=(source.number?'['+source.number+'] ':'')+source.title;
    const button=action(inline?'['+source.number+']':label,()=>showArticle(source),inline?'wiki-inline':'quiet wiki-source');
    button.title=label+' · '+source.packTitle+' · '+source.edition;button.setAttribute('aria-label',(source.number?'Source '+source.number+'. ':'')+'Read '+source.title+' on this device');return button;
  }
  for(const dialog of [article,library])dialog.querySelector('[data-close]').onclick=()=>dialog.close();
  const open=()=>{sync();if(!library.open)library.showModal();library.scrollTop=0;void refresh();};
  document.addEventListener('click',event=>{
    const button=event.target.closest('[data-wikipedia]');if(!button)return;
    const first=selected()[0],prompt=el('prompt');
    if(button.hasAttribute('data-wiki-starter')&&first&&el('local-tools').checked&&inChat()&&!prompt.disabled&&!prompt.value.trim()){
      prompt.value=examples[first].question;el('chat-form').requestSubmit();
    }else open();
  });
  el('prompt').addEventListener('input',()=>{requestedDraft='';sync();});
  el('local-tools').addEventListener('change',sync);
  const hash=()=>{if(location.hash==='#wikipedia')open();};
  window.addEventListener('hashchange',hash);hash();
  if(channel)channel.onmessage=()=>{invalidate();void refresh();};
  window.addEventListener('focus',refresh);
  window.addEventListener('storage',event=>{
    const pack=packs.find(p=>event.key==='wiki-use-'+p.id);
    if(pack){rows.get(pack.id).enabled=event.newValue==='yes';sync();}
  });
  void refresh().then(()=>{if(selected().length){el('local-tools').checked=true;sync();}});
  el('wiki-search').onsubmit=async e=>{
    e.preventDefault();invalidate();const turn=searchTurn,query=el('wiki-query').value.trim();if(!query)return;
    el('wiki-search-status').textContent='Searching on this device…';
    try{
      const hits=await searchWiki(packs.filter(p=>rows.get(p.id).saved).map(p=>p.id),query);
      if(turn!==searchTurn)return;
      el('wiki-search-status').textContent=hits.length?'Local articles':'No matching articles in your saved editions.';
      el('wiki-results').replaceChildren(...hits.map(s=>citation(s)));
    }catch(e){if(turn===searchTurn)el('wiki-search-status').textContent=e.message;}
  };
  return {selected:()=>activeIds.slice(),requested:text=>text===requestedDraft,citation,sync};
}
