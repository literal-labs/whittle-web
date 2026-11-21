// Executed inside a real model-loaded Chrome page by tools/benchmark.mjs.
export async function checkInteractiveChat(){
  const el=id=>document.getElementById(id);
  const wait=async(test,limit=180000)=>{
    const start=performance.now();
    while(!test()){
      if(performance.now()-start>limit)throw Error('Chat timed out: '+el('status').textContent);
      await new Promise(ok=>setTimeout(ok,50));
    }
  };
  const assert=(v,msg)=>{if(!v)throw Error(msg);};
  const trace=[];
  for(const row of [
    {name:'model calculator',prompt:'Use the calculator to multiply 48,213 by 7,919.',tools:true,thinking:false},
    {name:'word count',prompt:'Call word_count with text exactly "violet green violet". Then tell me the number of words.',tools:true,thinking:false},
    {name:'private document',prompt:'Which room hosts the marigold workshop?',tools:true,thinking:false},
    {name:'clock',prompt:'Call current_time with timezone UTC. What time does the tool report?',tools:true,thinking:false},
    {name:'thinking and calculator',prompt:'Use the calculator for 7183*29, then give the result.',tools:true,thinking:true},
    {name:'thinking starter',starter:'think',tools:false,thinking:true},
    {name:'sample file starter',starter:'file',tools:true,thinking:false},
    {name:'thinking',prompt:'What is 19 plus 23? Give the final number.',tools:false,thinking:true},
    {name:'direct chat',prompt:'Count from one to five in words.',tools:false,thinking:false},
  ]){
    if(!el('reset').disabled)el('reset').click();
    if(row.name==='private document'){
      const dt=new DataTransfer();dt.items.add(new File(['Building notes\nThe marigold workshop meets in Studio 17.\nEnd of notes.'],'studio-notes.txt',{type:'text/plain'}));
      el('document-file').files=dt.files;el('document-file').dispatchEvent(new Event('change'));await wait(()=>!el('prompt').disabled);
    }
    el('thinking').checked=row.thinking;el('local-tools').checked=row.tools;
    if(row.starter)el('log').querySelector('[data-starter="'+row.starter+'"]').click();
    else{
      el('prompt').value=row.prompt;el('prompt').dispatchEvent(new Event('input'));
      el('chat-form').requestSubmit();
    }
    await wait(()=>!el('prompt').disabled);
    const message=el('log').lastElementChild;
    const activities=[...message.querySelectorAll('.activity')].map(d=>({label:d.querySelector('summary').textContent,body:d.querySelector('.thinking-content,pre').textContent}));
    const answer=message.querySelector(':scope > .answer').textContent,status=el('status').textContent;
    trace.push({name:row.name,status,answer,activities});
    assert(answer.length>0,row.name+' returned no answer: '+JSON.stringify(trace.at(-1)));
    if(row.name==='model calculator'){
      assert(activities.some(a=>a.label.includes('Calculator')&&a.body.includes('381798747')),'Missing genuine calculator call: '+JSON.stringify(trace.at(-1)));
      assert(answer.replace(/[ ,]/g,'').includes('381798747'),'The answer omitted the calculator result: '+answer);
      el('show-activity').click();
      assert([...message.querySelectorAll('.activity')].every(d=>getComputedStyle(d).display==='none'),'Activity did not hide');
      const receipt=message.querySelector('.tool-receipt');
      assert(receipt.checkVisibility()&&receipt.textContent.includes('381798747')&&receipt.textContent.includes('Model requested'),'Calculator result missing from compact transcript');
      el('show-activity').click();
      const item=message.querySelector('.activity');item.querySelector('summary').click();assert(item.open,'Activity did not expand');item.querySelector('summary').click();
    }
    if(row.name==='direct chat')assert(message.querySelector('.tool-note')?.textContent==='Local tools off','Tool state missing on direct reply');
    if(row.name==='thinking starter')assert(/Thursday/i.test(answer),'The calendar starter did not answer Thursday');
    if(row.name==='sample file starter')assert(answer.includes('17')&&activities.some(a=>a.label.startsWith('File read')&&a.body.includes('Line 2:')),'The sample file starter did not read line 2');
    if(row.name==='word count')assert(activities.some(a=>a.label.includes('Word count')&&a.body.includes('"words":3')),'Word count did not run: '+JSON.stringify(trace.at(-1)));
    if(row.name==='private document')assert(activities.some(a=>a.label.startsWith('File read')&&a.body.includes('Line 2:'))&&answer.includes('17'),'Private document lookup failed: '+JSON.stringify(trace.at(-1)));
    if(row.name==='clock')assert(activities.some(a=>a.label.includes('Clock')&&a.body.includes('(UTC)')),'Clock did not run: '+JSON.stringify(trace.at(-1)));
    if(row.name==='thinking and calculator')assert(activities.some(a=>a.label.includes('Calculator')&&a.body.includes('208307')),'Combined thinking and calculator failed: '+JSON.stringify(trace.at(-1)));
    if(row.thinking)assert(activities.some(a=>a.label==='Thinking'&&a.body.length>0)&&!answer.includes('</think>'),'Thinking was not separated from answer');
    if(!row.thinking&&!row.tools)assert(!activities.length,'Disabled tools or thinking ran');
  }
  el('reset').click();
  return {trace,samples:[]};
}
