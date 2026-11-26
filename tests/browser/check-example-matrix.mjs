// Runs in the offline Chrome workspace. Each row starts a new conversation.
export const exampleQuestions={
  think:'If yesterday was two days before Friday, what day is today?',
  calc:'Use the calculator to multiply 48,213 by 7,919.',
  file:'Which room is the marigold workshop in? Cite the line in my notes.',
  train:'Which train gets me there before my meeting, and what will it cost for three people?',
  physics:'What is total internal reflection?',
  top:'Who was Jane Austen?'
};

export async function checkExample(row,question,trainFiles){
  const el=id=>document.getElementById(id);
  const wait=async fn=>{
    const end=Date.now()+240000;
    while(!fn()){
      if(Date.now()>end)throw Error('Timed out: '+el('status').textContent);
      await new Promise(resolve=>setTimeout(resolve,70));
    }
  };
  const toggle=(box,on)=>{if(box.checked!==on)box.click();};
  if(!el('reset').disabled)el('reset').click();
  el('wiki-source-button').click();
  toggle(el('local-tools'),true);
  for(const [i,id] of ['physics','top'].entries())toggle(document.querySelector('[data-pack='+id+'] input'),!!(row.packs&(1<<i)));
  document.querySelector('#wiki-library [data-close]').click();
  const sample={name:'field-notes.txt',text:'Workshop field notes\nThe marigold workshop meets in Studio 17.\nBring a pencil and a sketchbook.'};
  const files=row.example==='train'?trainFiles:row.example==='file'?[sample]:[{name:'Packing.txt',text:'Bring a pencil and a sketchbook.'}];
  if(row.files&&row.entry!=='starter'){
    const transfer=new DataTransfer();
    for(const f of files)transfer.items.add(new File([f.text],f.name));
    el('document-file').files=transfer.files;el('document-file').dispatchEvent(new Event('change'));
    await wait(()=>!el('prompt').disabled&&el('source-chips').children.length===files.length);
  }
  const starter=row.entry==='starter';
  toggle(el('local-tools'),starter&&['file','calc','train'].includes(row.example)?false:row.tools);
  toggle(el('thinking'),starter&&row.example==='think'?false:row.thinking);
  const failures=[];
  const expect=(test,message)=>{if(!test)failures.push(message);};
  const original=Worker.prototype.postMessage;
  let delivered;
  Worker.prototype.postMessage=function(data,...ports){
    if(data.type==='generate')delivered={seed:data.settings.seed,tools:data.settings.tools,thinking:data.settings.thinking,
      files:data.documents?.length??0,editions:data.wiki?.ids??data.wikiIds??[]};
    return original.call(this,data,...ports);
  };
  try{
    if(starter){
      el('log').querySelector('.more-examples').open=true;
      if(row.example==='train'){
        el('log').querySelector('[data-challenge]').click();el('submit').click();
      }else if(row.example==='top'&&row.packs===3){
        el('wiki-source-button').click();document.querySelector('[data-pack=top] .wiki-primary').click();
      }else{
        const selector=['physics','top'].includes(row.example)?'[data-wiki-starter]':'[data-starter='+row.example+']';
        el('log').querySelector(selector).click();
      }
      expect(el('log').querySelector('.message[data-role=user]')?.textContent==='You'+question,'wrong submitted starter question');
      expect(el('local-tools').checked===row.tools&&el('thinking').checked===row.thinking,'incorrect starter settings');
    }else{
      el('prompt').value=question;el('prompt').dispatchEvent(new Event('input'));el('submit').click();
    }
    await wait(()=>!el('prompt').disabled);
  }finally{Worker.prototype.postMessage=original;}
  const msg=el('log').querySelector('.message[data-role=assistant]:last-child');
  const answer=msg?.querySelector(':scope > .answer')?.textContent??'';
  const calls=[...(msg?.querySelectorAll('.tool-receipt')??[])].map(n=>n.textContent);
  const citations=[];
  for(const link of msg?.querySelectorAll(':scope > .answer button')??[]){
    if(citations.some(c=>c.label===link.textContent))continue;
    link.click();
    if(link.classList.contains('wiki-inline')){
      await wait(()=>el('article-credit').textContent.includes('Wikipedia contributors'));
      citations.push({label:link.textContent,title:el('article-title').textContent});
      document.querySelector('#wiki-article [data-close]').click();
    }else{
      citations.push({label:link.textContent,text:el('reader-pages').querySelector('[data-highlight]')?.textContent});
      if(el('source-reader').open)el('reader-close').click();
    }
  }
  const status=el('status').textContent;
  const wiki=calls.some(c=>c.startsWith('Wikipedia search')),calc=calls.some(c=>c.startsWith('Calculator'));
  const reads=calls.filter(c=>c.startsWith('File read')),hasFiles=row.tools&&row.files;
  const blocked=!answer&&el('prompt').value===question;
  expect(status.startsWith('Complete')||blocked,'turn did not finish');
  if(!blocked){
    expect(delivered?.tools===row.tools&&delivered?.thinking===row.thinking,'wrong inference mode');
    expect(delivered?.files===(hasFiles?files.length:0),'wrong files sent to worker');
    const expected=['physics','top'].filter((_,i)=>row.tools&&(row.packs&(1<<i)));
    expect(JSON.stringify(delivered?.editions)===JSON.stringify(expected),'wrong editions offered to inference');
  }else expect(!delivered,'blocked turn generated');
  expect(!calls.some(c=>/ · (failed|incomplete|cancelled)(?: ·|$)/.test(c)),'unsuccessful tool');
  expect(row.tools||!calls.length,'tool used while disabled');
  expect((row.tools&&row.packs)||!wiki,'Wikipedia used without selected edition');
  expect(!hasFiles||files.every(f=>reads.some(c=>c.includes(f.name))),'missing file read');
  expect(hasFiles||(!reads.length&&!citations.some(c=>c.text)),'inaccessible document used');
  const clean=answer.replace(/[ ,]/g,'');
  const unavailable=/need|please (?:attach|provide|share)|could you|can you (?:provide|share)|cannot|can.t|unable|don.t have|not (?:provided|specified|enough)|missing|attach|enable|turn on|access|tools (?:are |is )?off/i;
  const visible=answer||status;
  if(row.example==='calc'){
    expect(!wiki,'unrelated Wikipedia search');
    if(row.tools)expect(calc&&calls.some(c=>c.includes('381798747')),'missing exact calculator result');
    expect(clean.includes('381798747')||(!row.tools&&unavailable.test(visible)&&!/\d{6,}/.test(clean)),'incorrect product or unavailable-tool guidance');
  }else if(row.example==='think'){
    expect(/Thursday/i.test(answer)&&!/today is (?:Monday|Tuesday|Wednesday|Friday|Saturday|Sunday)|contradiction in the premise/i.test(answer)&&!wiki,'incorrect weekday or unnecessary lookup');
  }else if(row.example==='train'||row.example==='file'){
    expect(!wiki,'unrelated Wikipedia search');
    if(hasFiles&&row.example==='train'){
      expect(/Juniper/i.test(answer)&&/0?8:05/.test(answer)&&/0?9:35/.test(answer)&&/£\s*54|54\s*(?:GBP|pounds)/i.test(answer),'incorrect train, times or fare');
      expect(calc&&citations.some(c=>/Juniper.*09:35/.test(c.text))&&citations.some(c=>/Juniper.*18/.test(c.text)),'missing calculation or source rows');
    }else if(hasFiles){
      expect(/Studio\s*17/i.test(answer)&&citations.some(c=>/workshop meets in Studio 17/.test(c.text)),'wrong room or unsupported citation');
    }else{
      expect(unavailable.test(visible)&&!/(?:Studio\s*17|Juniper|£\s*54)/i.test(visible),'failed to request unavailable evidence');
    }
  }else{
    const physics=row.example==='physics';
    expect(physics?/reflect/i.test(answer)&&/critical angle|sufficiently oblique|sufficiently large angle/i.test(answer)&&/lower (?:refractive )?index|less (?:optically )?dense|rarer/i.test(answer)&&!/from (?:a |an )?(?:less dense|lower.index) medium (?:in)?to (?:a |an )?(?:denser|higher.index)/i.test(answer):
      /novelist|writer|author/i.test(answer)&&/English|British|England/i.test(answer),'incorrect encyclopedia answer');
    if(!physics){
      const birth=/born[^.!?]{0,75}?\b(1[678]\d{2})\b/i.exec(answer);
      const death=/died[^.!?]{0,75}?\b(1[678]\d{2})\b/i.exec(answer);
      const lifetime=/(?:lived from |\()(1[678]\d{2})\s*(?:to|–|-)\s*(1[678]\d{2})/i.exec(answer);
      expect((!birth||birth[1]==='1775')&&(!death||death[1]==='1817')&&(!lifetime||lifetime[1]==='1775'&&lifetime[2]==='1817'),'incorrect Austen dates');
      expect(!/six.{0,220}History of England/is.test(answer),'misidentified a major Austen novel');
    }
    const title=physics?'Total internal reflection':'Jane Austen';
    if(row.tools&&(row.packs&(physics?1:2)))expect(wiki&&citations.some(c=>c.title===title),'missing requested topic source');
    expect(!wiki||!citations.some(c=>c.title&&c.title!==title),'unrelated article citation');
  }
  return {...row,answer,status,delivered,calls,citations,failures};
}

// Exercise every start-button state, including the library picker and the
// controls that a demo enables. The generation matrix tests the resulting turns.
export async function checkStarterButtons(questions){
  const el=id=>document.getElementById(id);
  const toggle=(box,on)=>{if(on!==box.checked)box.click();};
  const form=el('chat-form'),results=[];
  let submitted=false;
  const observe=e=>{submitted=true;e.preventDefault();e.stopImmediatePropagation();};
  form.addEventListener('submit',observe,true);
  try{
    for(const packs of [0,1,2,3])for(const tools of [false,true])for(const thinking of [false,true]){
      for(const example of ['think','calc','file','train','wiki']){
        // The capture listener preserves an unsent draft, so reset its value too.
        el('reset').click();el('prompt').value='';el('prompt').dispatchEvent(new Event('input'));
        el('wiki-source-button').click();toggle(el('local-tools'),true);
        for(const [i,id] of ['physics','top'].entries())toggle(document.querySelector('[data-pack='+id+'] input'),!!(packs&(1<<i)));
        document.querySelector('#wiki-library [data-close]').click();
        toggle(el('local-tools'),tools);toggle(el('thinking'),thinking);
        const log=el('log');
        log.querySelector('.more-examples').open=true;
        const selector=example==='train'?'[data-challenge]':example==='wiki'?'[data-wiki-starter]':'[data-starter='+example+']';
        const button=log.querySelector(selector);
        if(!button.checkVisibility())throw Error('Unavailable example button '+example);
        submitted=false;button.click();
        const picker=el('wiki-library').open,files=el('source-chips').childElementCount;
        const expectedPicker=example==='wiki'&&(!tools||!packs);
        const effectiveTools=tools||['file','calc','train'].includes(example);
        const question=example==='wiki'?questions[packs&1?'physics':'top']:questions[example];
        const failures=[];
        if(picker!==expectedPicker||submitted!==(!expectedPicker&&example!=='train'))failures.push('wrong action');
        if(el('local-tools').checked!==effectiveTools||el('thinking').checked!==(thinking||example==='think'))failures.push('unexpected mode');
        if(question!==el('prompt').value&&!expectedPicker)failures.push('wrong question');
        if(files!==(example==='file'?1:example==='train'?2:0))failures.push('wrong files');
        results.push({example,packs,tools,thinking,effectiveTools,files,action:picker?'library':submitted?'submit':'prepared',failures});
        if(picker)document.querySelector('#wiki-library [data-close]').click();
      }
    }
  }finally{form.removeEventListener('submit',observe,true);}
  return results;
}
