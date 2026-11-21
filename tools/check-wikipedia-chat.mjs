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
    send('A cancelled lookup');el('chat-form').requestSubmit();await wait(ready);
    assert(turns.length===submitted&&el('prompt').value==='A cancelled lookup'&&last().querySelector('.tool-receipt').textContent.includes('cancelled'),'Cancelled search generated or lost its draft');
    const originalDirectory=StorageManager.prototype.getDirectory;
    try{
      StorageManager.prototype.getDirectory=async()=>{throw Error('Archive unavailable in test');};
      send('An unreadable edition');await wait(ready);
      assert(turns.length===submitted&&el('prompt').value==='An unreadable edition'&&last().querySelector('.tool-receipt').textContent.includes('failed'),'Failed lookup generated or lost its draft');
    }finally{StorageManager.prototype.getDirectory=originalDirectory;}
    return trace;
  }finally{Worker.prototype.postMessage=originalPost;}
}
