import {fileQuestions} from './file-questions.mjs';
import {prepareDocument,drawPdfPage} from './documents.mjs';
import {documentVersion,locationLabel,recordIndex,recordAt,comparesRevisions,trainFiles,trainQuestion} from './document-sources.mjs';
const el=id=>document.getElementById(id);
const element=(tag,text)=>{const n=document.createElement(tag);n.textContent=text;return n;};
const chunk=48;
export function installDocuments({ready,enableTools,changed}){
  const docs=new Map(),priorVersions=new Map(),positions=new WeakMap();
  const reader=el('source-reader'),pages=el('reader-pages');
  let opener=null,chipSignature='',serial=0,shown=null,page=0,editing=false,dirty=false,replaceKey=null,highlight=null,quoted=null,sampleKeys=[],epoch=0,loading=false,importJob=null;
  const sourceEditing=new URLSearchParams(location.search).get('documentEditor')==='1';
  let editor=null,editRequest=0;
  function canEdit(doc){
    if(!sourceEditing||doc.text.length>256*1024)return false;
    if(doc.separator){
      const width=doc.records[0].cells.length;
      return doc.records.length<=80&&width<=12&&doc.records.every(r=>r.cells.length===width);
    }
    return (['txt','md','json','yaml','yml','log'].includes(doc.ext))
      &&doc.text.split(/\r\n|[\r\n]/,2001).length<=2000;
  }
  function closeEditor(){
    editRequest++;editor?.destroy();editor=null;editing=false;dirty=false;
  }
  function error(text=''){el('attachment-error').textContent=text;el('attachment-error').hidden=!text;}
  let suggested=[];
  const choices=el('file-questions'),prompt=el('prompt');
  function showQuestions(){
    choices.hidden=!suggested.length||!ready()||!el('local-tools').checked||!!prompt.value.trim();
  }
  function suggest(documents){
    suggested=fileQuestions(documents);
    choices.replaceChildren(...suggested.map(question=>{
      const button=element('button',question);button.type='button';button.className='quiet';
      button.onclick=()=>{
        if(!ready()||prompt.value.trim()||!el('local-tools').checked)return;
        prompt.value=question;prompt.dispatchEvent(new Event('input'));el('chat-form').requestSubmit();
      };
      return button;
    }));
    showQuestions();
  }
  prompt.addEventListener('input',showQuestions);
  function sync(){
    showQuestions();
    const chips=el('source-chips'),signature=Array.from(docs.values(),d=>d.key+'/'+d.revision).join(',');
    if(chipSignature!==signature){
      chipSignature=signature;chips.replaceChildren();
      for(const doc of docs.values()){
      const chip=element('button','');chip.type='button';chip.className='source-chip';chip.setAttribute('aria-haspopup','dialog');
      chip.append(element('span',doc.name));
      chip.dataset.key=doc.key;chip.title='Preview '+doc.name+' · revision '+doc.revision;chip.onclick=()=>open(doc,null,chip);chips.append(chip);
      }
    }
    el('document-hint').textContent=docs.size?docs.size+' attached · '+(el('local-tools').checked?'available to Whittle':'file access off'):'';
    chips.dataset.off=String(!el('local-tools').checked);
    el('files-off').hidden=!docs.size||el('local-tools').checked;
    el('cancel-attachment').hidden=!loading;
    if(ready())el('reset').disabled=!docs.size&&!el('log').querySelector('.message');
    el('attach-open').disabled=!ready()||loading;
    if(shown){
      const current=docs.get(shown.key)===shown;
      el('reader-options').hidden=!current||editing;
      el('prior-source').hidden=current;
      el('prior-source').textContent=current?'':'Earlier source · Revision '+shown.revision;
      for(const id of ['reader-edit','reader-replace','reader-remove'])el(id).hidden=!current||editing;
      for(const id of ['reader-edit','reader-replace','reader-remove','reader-save'])el(id).disabled=!ready();
      el('reader-edit').hidden=!current||editing||!canEdit(shown);
      el('reader-edit').textContent=shown.separator?'Edit table':shown.ext==='txt'?'Edit text':'Edit source';
      el('reader-save').disabled=!ready()||!editor;
      el('reader-meta').textContent=(current?'Attached':'Earlier source')+' · Revision '+shown.revision+(current&&!canEdit(shown)?' · Preview only':'');
    }
    const empty=el('empty');
    if(empty){
      empty.querySelector('h2').textContent=docs.size?'Ask about your files':'Start a conversation';
      empty.querySelector('.examples').hidden=!!docs.size;
      const hint=empty.querySelector('#file-prompt-hint');
      hint.hidden=!docs.size;
      hint.textContent=el('prompt').value===trainQuestion?'Send the suggested question or write your own.':suggested.length?'Choose a question below or write your own.':'Write your question below.';
    }
  }
  function remember(){if(shown&&reader.open)positions.set(shown,{page,scroll:pages.scrollTop,pdf:el('pdf-view').hidden?null:pdfNumber,pdfTop:el('pdf-view').scrollTop});}
  function keepEdit(){
    if(!editing||!dirty)return false;
    el('reader-error').textContent='Save this edit or choose Discard changes before leaving.';
    el('reader-save').focus();return true;
  }
  function open(doc,number=null,invoker=document.activeElement,last=number,excerpt=null){
    if(!doc||keepEdit())return;
    el('reader-options').open=false;
    remember();closeEditor();shown=doc;highlight=number==null?null:[number,last];quoted=excerpt?.replace(/^…|…$/g,'')??null;editing=false;
    const saved=positions.get(doc);
    const index=number==null?-1:recordIndex(doc,number);
    page=index>=0?Math.floor(index/chunk):saved?.page??0;
    el('reader-title').textContent=doc.name;
    if(!reader.open){opener=invoker;reader.showModal();el('reader-close').focus({preventScroll:true});}
    draw();
    if(index<0){pages.scrollTop=saved?.scroll??0;if(saved?.pdf&&doc.original)void originalPage(saved.pdf,saved.pdfTop);}
    else{
      const match=pages.querySelector('[data-highlight]');
      if(match)pages.scrollTop+=match.getBoundingClientRect().top-pages.getBoundingClientRect().top-(pages.clientHeight-match.offsetHeight)/2;
    }
  }
  let pdfJob=null,pdfNumber=1;
  function resetPdf(){
    pdfJob?.abort();pdfJob=null;el('pdf-view').hidden=true;el('pdf-controls').hidden=editing||!shown?.original;
    el('pdf-status').textContent='';el('pdf-toggle').textContent='View original PDF page';
  }
  async function originalPage(n,scroll=0){
    pdfJob?.abort();const job=new AbortController();pdfJob=job;pdfNumber=n;
    const original=shown.original,rec=recordAt(shown,highlight?.[0]);
    el('pdf-view').hidden=false;pages.hidden=true;el('reader-pager').hidden=true;
    el('pdf-toggle').textContent='Read extracted text';el('pdf-status').textContent='Opening page '+n+'…';
    const canvas=document.createElement('canvas');canvas.setAttribute('aria-label','Original PDF · page '+n);
    el('pdf-view').querySelector('canvas').replaceWith(canvas);
    el('pdf-prev').disabled=el('pdf-next').disabled=true;
    try{
      const total=await drawPdfPage(original,n,rec?.page===n?rec.text:null,canvas,job.signal);
      if(job.signal.aborted)return;
      el('pdf-view').scrollTop=scroll;el('pdf-status').textContent='Page '+n+' of '+total;el('pdf-prev').disabled=n<=1;el('pdf-next').disabled=n>=total;
    }catch(e){if(!job.signal.aborted){draw();el('pdf-status').textContent='Original page unavailable. You can read the extracted text.';el('pdf-status').title=e.message;}}
  }
  el('pdf-toggle').onclick=()=>{if(el('pdf-view').hidden){const rec=recordAt(shown,highlight?.[0])??shown.records[page*chunk];void originalPage(rec.page||1);}else draw();};
  el('pdf-prev').onclick=()=>void originalPage(pdfNumber-1);el('pdf-next').onclick=()=>void originalPage(pdfNumber+1);
  function draw(){
    resetPdf();sync();pages.replaceChildren();el('reader-editor').hidden=!editing;pages.hidden=editing;
    el('reader-pager').hidden=editing||shown.records.length<=chunk;
    if(editing)return;
    pages.classList.toggle('editable-table',!!shown.separator&&!highlight&&docs.get(shown.key)===shown&&canEdit(shown));
    const slice=shown.records.slice(page*chunk,(page+1)*chunk);
    function renderTable(header,rows){
      const table=element('table',''),head=table.createTHead(),body=table.createTBody();
      table.setAttribute('aria-label',shown.name+' · table at '+locationLabel(shown,header));
      const headings=head.insertRow();headings.append(element('th',shown.separator?'Row':'Line'));
      for(const name of header.cells){const th=element('th',name);th.scope='col';headings.append(th);}
      if(highlight&&header.number>=highlight[0]&&header.number<=highlight[1])headings.dataset.highlight='';
      for(const r of rows){
        if(r.number===header.number)continue;
        const tr=body.insertRow();tr.dataset.row=r.number;if(highlight&&r.number>=highlight[0]&&r.number<=highlight[1])tr.dataset.highlight='';
        const index=element('th',r.number);index.scope='row';tr.append(index);
        for(const cell of r.cells)tr.append(element('td',cell));
      }
      pages.append(table);
    }
    if(shown.separator)renderTable(shown.records[0],slice);
    else{
      let previous=-1;
      for(let i=0;i<slice.length;i++){
        const r=slice[i];
        if(r.header){
          let end=i+1;while(end<slice.length&&slice[end].header===r.header)end++;
          renderTable(r.header,slice.slice(i,end));i=end-1;continue;
        }
        if(r.page&&r.page!==previous){pages.append(element('h3','Page '+r.page));previous=r.page;}
        const line=element('div','');line.className='source-line';
        const content=element(/^#{1,6} /.test(r.text)?'strong':'span',r.text.replace(/^#{1,6} /,''));
        if(highlight?.[0]===r.number&&quoted&&quoted.length<content.textContent.length){
          const text=content.textContent,at=text.indexOf(quoted);
          if(at>=0)content.replaceChildren(text.slice(0,at),element('mark',quoted),text.slice(at+quoted.length));
        }
        line.append(element('small',String(r.number)),content);
        if(highlight&&r.number>=highlight[0]&&r.number<=highlight[1])line.dataset.highlight='';pages.append(line);
      }
    }
    el('reader-prev').disabled=page===0;el('reader-next').disabled=(page+1)*chunk>=shown.records.length;
    el('reader-range').textContent=(page*chunk+1)+'–'+Math.min((page+1)*chunk,shown.records.length)+' of '+shown.records.length;
  }
  for(const [id,delta] of [['reader-prev',-1],['reader-next',1]])el(id).onclick=()=>{page+=delta;draw();pages.scrollTop=0;pages.focus();};
  function end(){
    if(!reader.open)return;
    remember();reader.close();
  }
  reader.oncancel=e=>{if(keepEdit())e.preventDefault();else remember();};
  reader.onclose=()=>{
    if(reader.open)return;
    remember();shown=null;resetPdf();closeEditor();el('reader-fields').replaceChildren();sync();
    if(opener?.isConnected&&(document.activeElement===document.body||reader.contains(document.activeElement)))opener.focus({preventScroll:true});
    opener=null;
  };
  el('reader-close').onclick=()=>{if(!keepEdit())end();};
  async function edit(row=0,column=0,selectCell=false){
    if(!shown||docs.get(shown.key)!==shown||!ready()||editing||!canEdit(shown))return;
    const source=shown,ticket=++editRequest;
    editing=true;dirty=false;draw();
    const message=el('reader-error');message.textContent='';
    el('reader-undo').disabled=el('reader-redo').disabled=true;
    try{
      const {mountEditor}=await import('./document-editor.mjs');
      if(ticket!==editRequest||!reader.open||source!==shown)return;
      editor=mountEditor(el('reader-fields'),source,{row,column,selectCell,
        onSave:()=>el('reader-save').click(),
        onChange(modified,undo,redo){
          dirty=modified;el('reader-undo').disabled=!undo;el('reader-redo').disabled=!redo;
        }
      });
      sync();
    }catch(e){if(ticket===editRequest)message.textContent='Could not open the editor. '+e.message;}
  }
  pages.addEventListener('click',event=>{
    const cell=event.target.closest('td');
    if(cell&&pages.classList.contains('editable-table')&&getSelection().isCollapsed)
      void edit(Number(cell.parentElement.dataset.row)-1,cell.cellIndex-1,true);
  });
  el('reader-edit').onclick=()=>{
    const number=highlight?.[0]??shown.records[page*chunk].number;
    void edit(number-1);
  };
  el('reader-undo').onclick=()=>editor?.undo();
  el('reader-redo').onclick=()=>editor?.redo();
  el('reader-discard').onclick=()=>{closeEditor();draw();el('reader-options').open=true;el('reader-edit').focus();};
  el('reader-save').onclick=()=>{
    if(!ready()||!editor||docs.get(shown.key)!==shown)return;
    try{
      const text=dirty?editor.value():shown.text;
      if(new Blob([text]).size>4*1024*1024)throw Error('Keep the edited copy under 4 MiB.');
      const next=text===shown.text?shown:documentVersion(shown.name,text,shown.key,shown.revision+1);
      dirty=false;if(next!==shown)priorVersions.set(shown.key,shown);docs.set(next.key,next);suggest([next]);
      end();sync();el('document-hint').textContent=next.name+' saved · revision '+next.revision;
      el('source-chips').querySelector('[data-key='+next.key+']')?.focus();
    }catch(e){el('reader-error').textContent=e.message;}
  };
  el('reader-remove').onclick=()=>{
    if(!ready()||docs.get(shown.key)!==shown)return;
    priorVersions.delete(shown.key);docs.delete(shown.key);suggest([...docs.values()]);
    end();sync();el('attach-open').focus();
  };
  function choose(key){replaceKey=key;el('document-file').multiple=key===null;el('document-file').value='';el('document-file').click();}
  el('reader-replace').onclick=()=>choose(shown.key);
  el('attach-open').onclick=()=>choose(null);
  const input=el('document-file');
  el('cancel-attachment').onclick=()=>{
    epoch++;importJob?.abort();importJob=null;loading=false;changed(false);sync();el('document-hint').textContent='File read cancelled';el('attach-open').focus();
  };
  async function addFiles(selected,key=null){
    const ticket=epoch;
    if(!ready()||!selected.length||loading||reader.open&&keepEdit())return;
    loading=true;const job=new AbortController();importJob=job;changed(true);error();
    try{
      if(key&&selected.length!==1)throw Error('Choose one file to replace this document.');
      if(docs.size+selected.length-(key?1:0)>8)throw Error('Use up to eight files per chat. Remove a file and try again.');
      if(reader.open)end();
      const prepared=[];
      for(const file of selected){
        const normalized=await prepareDocument(file,job.signal);
        if(ticket!==epoch)return;
        const previous=docs.get(key);
        const doc=documentVersion(file.name,await normalized.text(),key??'D'+(++serial),previous?previous.revision+1:1,normalized);
        if(doc.ext==='pdf')doc.original=file;
        prepared.push(doc);
      }
      if(ticket!==epoch)return;
      if(key)priorVersions.set(key,docs.get(key));
      for(const doc of prepared)docs.set(doc.key,doc);
      suggest(prepared);enableTools();if(key){sync();open(prepared[0],null,el('source-chips').querySelector('[data-key='+key+']'));}
    }catch(e){if(ticket===epoch){if(reader.open)end();error(e.message);}}
    finally{if(ticket===epoch){importJob=null;loading=false;changed(false);sync();}}
  };
  input.onchange=()=>{
    const files=Array.from(input.files),key=replaceKey;replaceKey=null;input.value='';void addFiles(files,key);
  };
  const conversation=el('conversation');
  let dragDepth=0;
  const fileDrag=e=>e.dataTransfer?.types.includes('Files');
  conversation.addEventListener('dragenter',e=>{if(fileDrag(e)){e.preventDefault();dragDepth++;conversation.classList.toggle('file-drag',ready());}});
  conversation.addEventListener('dragover',e=>{if(fileDrag(e)){e.preventDefault();e.dataTransfer.dropEffect=ready()?'copy':'none';}});
  conversation.addEventListener('dragleave',e=>{if(fileDrag(e)&&--dragDepth<=0){dragDepth=0;conversation.classList.remove('file-drag');}});
  conversation.addEventListener('drop',e=>{
    if(!fileDrag(e))return;e.preventDefault();dragDepth=0;conversation.classList.remove('file-drag');
    if(ready())void addFiles(Array.from(e.dataTransfer.files));
  });
  function addSample(name,text){const doc=documentVersion(name,text,'D'+(++serial));docs.set(doc.key,doc);enableTools();sync();return doc;}
  function startChallenge(){
    if(!ready())return;
    const missing=trainFiles.filter((_,i)=>!docs.has(sampleKeys[i]));
    if(docs.size+missing.length>8){error('Make room for the sample files first.');return;}
    for(const [i,f] of trainFiles.entries())if(!docs.has(sampleKeys[i]))sampleKeys[i]=addSample(f.name,f.text).key;
    enableTools();
    const prompt=el('prompt');
    if(!prompt.value.trim())prompt.value=trainQuestion;
    prompt.dispatchEvent(new Event('input',{bubbles:true}));sync();
    el('submit').focus({preventScroll:true});
  }
  document.addEventListener('click',event=>{if(event.target.closest('[data-challenge]'))startChallenge();});
  function snapshot(question){
    const versions=new Map(docs),payload=[];
    for(const {key,name,revision,file} of versions.values())payload.push({key,name,revision,file,passages:[]});
    if(comparesRevisions(question))for(const [key,old] of priorVersions){
      const alias=key+'V'+old.revision;
      versions.set(alias,old);
      payload.push({key:alias,name:old.name,revision:old.revision,file:old.file,historical:true,currentKey:key,passages:[]});
    }
    return {payload,versions,allowed:new Map(),excerpts:new Map()};
  }
  function received(snapshot,key,passages){
    const doc=snapshot?.versions.get(key);
    if(!doc)return;
    const entry=snapshot.payload.find(d=>d.key===key);
    for(const p of passages){
      const id=key+':'+p.number;
      if(!recordAt(doc,p.number))continue;
      if(!snapshot.allowed.has(id))entry.passages.push(p);
      snapshot.allowed.set(id,doc);snapshot.excerpts.set(id,p.excerpt);
    }
  }
  function citation(doc,number,last=number,excerpt=null){
    const record=recordAt(doc,number);if(!record)return null;
    const version=docs.get(doc.key)===doc?'':' · earlier v'+doc.revision;
    const button=element('button',doc.name+version+' · '+locationLabel(doc,record)+(last===number?'':'–'+last));button.type='button';button.className='doc-citation';
    button.title='Open '+doc.name+' · revision '+doc.revision;button.onclick=event=>open(doc,number,event.currentTarget,last,excerpt);return button;
  }
  function linkQuotedLines(answer,snapshot){
    const normalize=text=>(text.toLowerCase().match(/[\p{L}\p{N}]+/gu)??[]).join(' ');
    // Only attach an automatic inline link when the reply repeats an entire
    // source line verbatim apart from punctuation and case.
    const byText=new Map();
    for(const d of snapshot.payload){
      const doc=snapshot.versions.get(d.key);
      for(const p of d.passages){
        const record=recordAt(doc,p.number);
        if(record.text.length>1000||p.excerpt.startsWith('…')||p.excerpt.endsWith('…'))continue;
        const text=normalize(record.text);
        if(text.length>=12)byText.set(text,byText.has(text)?null:{doc,number:p.number});
      }
    }
    for(const block of answer.querySelectorAll('p,li')){
      if(block.querySelector('.doc-citation,p,li'))continue;
      const hit=byText.get(normalize(block.textContent));if(!hit)continue;
      const link=citation(hit.doc,hit.number);
      link.title='Matching text in '+link.title;link.dataset.origin='text-match';block.append(' ',link);
    }
  }
  function evidenceList(snapshot){
    const details=element('details','');details.className='retrieved-docs';
    details.append(element('summary','Read passages from '+snapshot.versions.size+' local file'+(snapshot.versions.size===1?'':'s')));
    details.addEventListener('toggle',()=>{
      if(!details.open||details.children.length>1)return;
      for(const payload of snapshot.payload){
      const doc=snapshot.versions.get(payload.key),section=element('section','');section.append(element('strong',doc.name+' · revision '+doc.revision));
      for(const p of payload.passages){
        const row=element('div','');row.append(citation(doc,p.number,p.number,p.excerpt),element('span',p.excerpt));section.append(row);
      }
        details.append(section);
      }
    });
    return details;
  }
  return {sync,snapshot,dismissQuestions(){suggest([]);},received,citation,linkQuotedLines,evidenceList,addSample,startChallenge,open,get size(){return docs.size;},
    clear(){
      epoch++;importJob?.abort();importJob=null;loading=false;docs.clear();priorVersions.clear();suggest([]);serial=0;sampleKeys=[];end();
      shown=null;highlight=quoted=null;opener=null;closeEditor();resetPdf();pages.replaceChildren();
      el('reader-title').textContent='';el('reader-meta').textContent='';el('reader-fields').replaceChildren();
      const canvas=el('pdf-view').querySelector('canvas');canvas.width=canvas.height=0;error();sync();
    }};
}
