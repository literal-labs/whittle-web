// Fixtures and assertions stay outside the app and its offline cache.
export async function checkConversations(variation=0){
  const el=id=>document.getElementById(id);
  const turns=[],failures=[];
  const expect=(value,why)=>{if(!value)failures.push(why);};
  const wait=async check=>{
    const end=Date.now()+240000;
    while(!check()){if(Date.now()>end)throw Error('Conversation timed out: '+el('status').textContent);await new Promise(r=>setTimeout(r,60));}
  };
  async function files(entries,replace=false){
    const data=new DataTransfer();for(const [name,text] of entries)data.items.add(new File([text],name));
    if(replace){
      el('source-chips').lastElementChild.click();el('reader-options').open=true;
      const picker=el('document-file'),click=picker.click;picker.click=()=>{};
      try{el('reader-replace').click();}finally{picker.click=click;}
      picker.files=data.files;picker.dispatchEvent(new Event('change'));
      await wait(()=>!el('prompt').disabled&&el('source-reader').open);el('reader-close').click();
    }else{
      el('conversation').dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:data}));
      await wait(()=>!el('prompt').disabled&&el('source-chips').children.length===entries.length);
    }
  }
  async function ask(question,button){
    if(button)button.click();else{
      el('prompt').value=question;el('prompt').dispatchEvent(new Event('input'));el('chat-form').requestSubmit();
    }
    await wait(()=>!el('prompt').disabled);
    const reply=el('log').lastElementChild,answer=reply.querySelector(':scope > .answer')?.textContent??'';
    const calls=Array.from(reply.querySelectorAll('.tool-receipt'),n=>n.textContent);
    const citations=[];
    for(const link of reply.querySelectorAll(':scope > .answer .doc-citation')){
      if(citations.some(c=>c.label===link.textContent))continue;
      link.click();const text=el('reader-pages').querySelector('[data-highlight]')?.textContent;
      citations.push({label:link.textContent,text});el('reader-close').click();
    }
    expect(el('status').textContent.startsWith('Complete')&&answer,'Incomplete reply: '+question);
    expect(!calls.some(c=>/Wikipedia| · failed| · incomplete/.test(c)),'Unexpected tool: '+question);
    const t={question,answer,calls,citations};turns.push(t);return t;
  }
  const [service,fare,revised,group]=variation?['Bracken',13,16,5]:['Sorrel',17,21,4];
  const rates=n=>'Service,Single fare per person (GBP)\n'+service+','+n+'\nLinden,9';
  const money=(t,n)=>new RegExp('(?:£\\s*'+n+'\\b|\\b'+n+'\\s*(?:pounds|GBP))','i').test(t.answer);
  el('reset').click();el('thinking').checked=false;
  await files([['Departures.txt','We must reach Selby by 11:00.\n'+service+' departs at 09:10 and arrives at 10:40.\nLinden departs at 10:25 and arrives at 11:15.'],['Tickets.csv',rates(fare)]]);
  const first=await ask(variation?'Which service makes the deadline, and how much for two passengers?':'Which departure gets us there in tiem, and what is the fare for two adults?');
  expect(first.answer.includes(service)&&money(first,fare*2)&&first.citations.some(c=>c.text?.includes('10:40'))&&first.citations.some(c=>c.text?.includes(String(fare))),'First journey answer or citations');
  expect(!/neither (?:train|service|option|qualifies)|both (?:options |trains )?arrive (?:after|late)/i.test(first.answer),'Contradictory arrival claim');
  const oldLink=el('log').lastElementChild.querySelector('.doc-citation[title*="Tickets"]');
  const follow=await ask(variation?'And if five of us went?':'What about four of us?');
  expect(money(follow,group*fare)&&follow.calls.some(c=>c.startsWith('Calculator')&&c.includes('= '+group*fare))&&follow.citations.some(c=>c.text?.includes(String(fare))),'Follow-up quantity or fare citation');
  await files([['Tickets.csv',rates(revised)]],true);
  const change=await ask(variation?'I replaced the prices. What changed for our group?':'What changed for our group?');
  expect(money(change,group*revised)&&money(change,group*fare)&&change.citations.some(c=>c.text?.includes(String(revised)))&&change.citations.some(c=>c.label.includes('earlier')&&c.text?.includes(String(fare))),'Revision comparison');
  if(oldLink){oldLink.click();expect(el('prior-source').textContent.includes('Earlier')&&el('reader-pages').querySelector('[data-highlight]')?.textContent.includes(String(fare)),'Earlier citation lost');el('reader-close').click();}
  const missing=await ask(variation?'What carriage is printed on our tickets?':'Which platform should we wait on?');
  expect(/not |no |missing|doesn.t|don.t|cannot|unknown|isn.t|unspecified/i.test(missing.answer)&&!/(?:platform|carriage)\s+(?:number\s+)?\d/i.test(missing.answer),'Missing ticket detail invented');
  const wrongLabel=new RegExp('\\b(?:passengers?|carriages?|platforms?)\\s+(?:(?:named|called|are|is)\\s+)?(?:'+service+'|Linden)\\b','i');
  expect(!wrongLabel.test(missing.answer),'Service names assigned to an unrelated ticket field');
  const detail=variation?'Coach':'Platform',value=variation?'C7':'4B';
  await files([['Tickets.csv','Service,Single fare per person (GBP),'+detail+'\n'+service+','+revised+','+value+'\nLinden,9,8A']],true);
  const present=await ask(variation?'What carriage is printed on the Bracken ticket?':'Which platform does Sorrel use?');
  expect(present.answer.includes(value)&&!present.answer.includes('8A')&&present.citations.some(c=>c.text?.includes(service)&&c.text?.includes(value)),'Available ticket detail or its row citation missing');
  const unrelated=await ask(variation?'Switching topics: what is 34 plus 29?':'Separate question: what is 23 plus 19?');
  expect(unrelated.answer.includes(variation?'63':'42')&&!unrelated.citations.length&&!/train|fare|tickets\.csv/i.test(unrelated.answer),'New topic contaminated by documents');
  el('reset').click();
  const unclear=await ask('How much will it be?');
  expect(unclear.answer.includes('?')&&(unclear.answer.match(/\?/g)??[]).length===1&&!/£\s*\d|\$\s*\d/.test(unclear.answer),'Expected one clarifying question');
  const clarified=await ask(variation?'The room costs £12 per hour and we need it for 3 hours.':'I meant the hall rental. It is £11 per hour for 3 hours.');
  expect(money(clarified,variation?36:33)&&!clarified.citations.length,'Clarification was not used');
  return {variation,turns,failures};
}
