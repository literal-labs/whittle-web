// Exercise the two questions actually offered, from drop to highlighted citation.
export async function checkFileJourney(){
  const el=id=>document.getElementById(id);
  const cases=[
    {name:'Bill.txt',body:'Invoice K74\nAmount due: £76.40\nPayment due: 18 October',answers:['76.40','18 October']},
    {name:'Afternoon.csv',body:'Service,Departure,Arrival\nOriel,14:08,15:26\nMica,16:20,17:32',answers:['14:08','15:26']},
    {name:'Handover.md',body:'Team handover\nLina will send the access cards by Friday.\nBring the spares.',answers:['access cards','Friday']}
  ];
  const turns=[];
  const wait=async fn=>{
    const end=Date.now()+180000;
    while(!fn()){if(Date.now()>end)throw Error('File journey timed out: '+el('status').textContent);await new Promise(r=>setTimeout(r,65));}
  };
  for(const test of cases)for(const [index,expected] of test.answers.entries()){
    el('reset').click();el('thinking').checked=false;
    el('prompt').value='Keep this draft';el('prompt').dispatchEvent(new Event('input'));
    const data=new DataTransfer();data.items.add(new File([test.body],test.name));
    el('conversation').dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:data}));
    await wait(()=>!el('prompt').disabled&&el('source-chips').children.length===1);
    const choices=el('file-questions');
    if(!choices.hidden||el('prompt').value!=='Keep this draft')throw Error('Import changed the draft');
    el('prompt').value='';el('prompt').dispatchEvent(new Event('input'));
    el('local-tools').click();if(!choices.hidden)throw Error('Suggestions active with tools disabled');el('local-tools').click();
    if(choices.hidden||choices.children.length!==2)throw Error('Expected two questions for '+test.name);
    const question=choices.children[index].textContent;
    choices.children[index].click();await wait(()=>!el('prompt').disabled);
    const msg=el('log').lastElementChild,answer=msg.querySelector(':scope > .answer')?.textContent??'';
    const links=[...msg.querySelectorAll(':scope > .answer .doc-citation')];
    const cited=[];
    for(const link of links){link.click();cited.push(el('reader-pages').querySelector('[data-highlight]')?.textContent);el('reader-close').click();}
    const turn={file:test.name,question,answer,cited,status:el('status').textContent};
    if(!choices.hidden||!turn.status.startsWith('Complete')||!answer.toLowerCase().includes(expected.toLowerCase())||!cited.some(r=>r?.toLowerCase().includes(expected.toLowerCase())))throw Error('Suggestion failed '+JSON.stringify(turn));
    turns.push(turn);
  }
  return turns;
}
