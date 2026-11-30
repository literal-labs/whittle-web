// Run inside a model-loaded chat with the Physics and Top articles editions selected.
export async function checkWikipediaChat(thinking=true){
  const el=id=>document.getElementById(id);
  const assert=(value,message)=>{if(!value)throw Error(message);};
  const wait=async test=>{
    const end=Date.now()+180000;
    while(!test()){
      if(Date.now()>end)throw Error('Chat timed out: '+el('status').textContent);
      await new Promise(resolve=>setTimeout(resolve,50));
    }
  };
  const send=text=>{el('prompt').value=text;el('chat-form').requestSubmit();};
  const last=()=>el('log').lastElementChild;
  const ready=()=>!el('prompt').disabled;
  const turns=[],originalPost=Worker.prototype.postMessage;
  const trace=[];
  Worker.prototype.postMessage=function(data,...rest){
    if(data.type==='generate')turns.push({data,firstLabel:last().querySelector('.tool-receipt')?.textContent});
    return originalPost.call(this,data,...rest);
  };
  try{
    assert(el('local-tools').checked&&el('wiki-source-button').textContent.includes('Physics + Top articles'),'Select both Wikipedia editions and enable tools');
    if(el('thinking').checked!==thinking)el('thinking').click();
    for(const [question,title,fact] of [
      ['What is total internal reflection?','Total internal reflection','refractive index'],
      ['Tell me the plot of Harry potter and chamber of secrets','Harry Potter and the Chamber of Secrets','magically immobilised']
    ]){
      send(question);await wait(ready);
      const {data,firstLabel}=turns.at(-1),message=last();
      assert(data.wiki.question===question&&data.wiki.ids.length===2,'Wrong question or editions');
      assert(firstLabel.includes('matching article')&&firstLabel.includes('Automatic'),'Search must finish before generation');
      assert(data.wiki.sources[0].title===title&&data.messages.at(-1).content.includes(fact),'Missing expected source in model input');
      assert(new Set(data.wiki.sources.map(s=>s.passage)).size===data.wiki.sources.length,'Duplicate passage');
      const first=message.querySelector('.activity');
      assert(first.querySelector('summary').textContent===firstLabel&&first.querySelector('pre').textContent.includes(fact),'Missing transcript entry');
      const answer=message.querySelector(':scope > .answer');
      if(title==='Harry Potter and the Chamber of Secrets'){
        assert(/Hogwarts/i.test(answer.textContent)&&/attack|petrif|immobili/i.test(answer.textContent)&&/investigat|mystery|uncover/i.test(answer.textContent),'Missing the central incident in the retrieved synopsis');
        assert(!/horcrux|death eaters/i.test(answer.textContent),'The model added a plot claim absent from this synopsis');
      }else assert(/reflect/i.test(answer.textContent)&&/angle|oblique/i.test(answer.textContent),'Reflection answer missed the angle condition');
      const citation=answer.querySelector('button');
      assert(citation?.textContent==='[1]','Answer omitted first citation');
      citation.click();await wait(()=>el('article-credit').textContent.includes('Wikipedia contributors'));
      assert(el('article-title').textContent===title,'Citation opened the wrong article');
      el('wiki-article').querySelector('[data-close]').click();
      trace.push({question,search:firstLabel,title,answer:answer.textContent});
      if(el('show-activity').checked)el('show-activity').click();
      assert(message.querySelector('.tool-receipt').checkVisibility()&&!first.checkVisibility(),'Compact tool log missing with details hidden');
    }
    const submitted=turns.length;
    send('Search Wikipedia for a cancelled lookup');el('chat-form').requestSubmit();await wait(ready);
    assert(turns.length===submitted&&el('prompt').value==='Search Wikipedia for a cancelled lookup'&&last().querySelector('.tool-receipt').textContent.includes('cancelled'),'Cancelled search generated or lost its draft');
    const originalDirectory=StorageManager.prototype.getDirectory;
    try{
      StorageManager.prototype.getDirectory=async()=>{throw Error('Archive unavailable in test');};
      send('Search Wikipedia for an unreadable edition');await wait(ready);
      assert(turns.length===submitted&&el('prompt').value==='Search Wikipedia for an unreadable edition'&&last().querySelector('.tool-receipt').textContent.includes('failed'),'Failed lookup generated or lost its draft');
    }finally{StorageManager.prototype.getDirectory=originalDirectory;}
    return trace;
  }finally{Worker.prototype.postMessage=originalPost;}
}

// Both sources are necessary for this answer. The private note identifies the
// author and the selected local edition supplies the birth date.
export async function checkFileAndWikipedia(){
  const el=id=>document.getElementById(id);
  const wait=async fn=>{const end=Date.now()+180000;while(!fn()){if(Date.now()>end)throw Error('Mixed-source turn timed out');await new Promise(r=>setTimeout(r,70));}};
  el('reset').click();el('thinking').checked=false;
  const transfer=new DataTransfer();transfer.items.add(new File(['Club name: Copper Finch.\nOur selected author is Jane Austen.'],'Club.txt'));
  el('document-file').files=transfer.files;el('document-file').dispatchEvent(new Event('change'));
  await wait(()=>!el('prompt').disabled);
  el('prompt').value='What is the name of my club? Then look up the author named in my note on Wikipedia and tell me when she was born. Cite the file for the club and the article for the date.';
  el('chat-form').requestSubmit();await wait(()=>!el('prompt').disabled);
  const message=el('log').lastElementChild,answer=message.querySelector('.answer');
  const calls=[...message.querySelectorAll('.tool-receipt')].map(n=>n.textContent);
  const complete=el('status').textContent.startsWith('Complete');
  const readFile=calls[0]?.startsWith('File read');
  const searched=calls.some(s=>s.startsWith('Wikipedia search')&&s.includes('Model requested'));
  const citedBoth=answer.querySelector('.doc-citation')&&answer.querySelector('.wiki-inline');
  const correct=/Copper Finch/i.test(answer.textContent)&&/16 December 1775|December 16,? 1775/i.test(answer.textContent);
  const inventedConflict=/1767|discrepancy|conflict/i.test(answer.textContent);
  if(!complete||!readFile||!searched||!citedBoth||!correct||inventedConflict){
    throw Error('Mixed-source check failed '+JSON.stringify({status:el('status').textContent,answer:answer.textContent,calls}));
  }
  return {answer:answer.textContent,calls};
}

export async function checkCalendarChat(){
  const el=id=>document.getElementById(id);
  const answers=[];
  for(const starter of [true,false]){
    el('reset').click();
    if(!el('wiki-source-button').textContent.includes('Top articles')||!el('local-tools').checked)throw Error('Top articles must be enabled');
    if(starter)document.querySelector('#log [data-starter=think]').click();
    else{
      el('thinking').checked=false;
      el('prompt').value='If a meeting is two days after Tuesday, what day is the meeting?';
      el('chat-form').requestSubmit();
    }
    const end=Date.now()+180000;
    while(el('prompt').disabled&&Date.now()<end)await new Promise(resolve=>setTimeout(resolve,70));
    const reply=el('log').lastElementChild,answer=reply.querySelector(':scope > .answer')?.textContent;
    const tools=[...reply.querySelectorAll('.tool-receipt')].map(node=>node.textContent);
    if(!el('status').textContent.startsWith('Complete')||!answer?.includes('Thursday')||
      /wikipedia|Robin Friday|Beatles/i.test(answer)||tools.some(t=>/Wikipedia/i.test(t))||reply.querySelector('.wiki-source,.wiki-inline')){
      throw Error('Calendar route failed '+JSON.stringify({starter,answer,tools}));
    }
    answers.push({starter,answer,tools});
  }
  return answers;
}
