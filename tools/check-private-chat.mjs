// Run on a fresh model-loaded page. Tests go through the composer and reader.
export async function checkTrainJourney(thinking=false){
  const el=id=>document.getElementById(id);
  const assert=(test,label)=>{if(!test)throw Error(label);};
  const wait=async fn=>{
    const start=performance.now();
    while(!fn()){if(performance.now()-start>150000)throw Error('Timed out · '+el('status').textContent);await new Promise(resolve=>setTimeout(resolve,60));}
  };
  const transcript=[],elapsedStart=performance.now();
  let streamedCitation=false,firstVerifiedMs;
  const observer=new MutationObserver(()=>{
    if(el('prompt').disabled&&el('log').lastElementChild?.querySelector(':scope > .answer .doc-citation'))streamedCitation=true;
  });
  observer.observe(el('log'),{childList:true,subtree:true});
  el('thinking').checked=thinking;
  if(!el('source-chips').children.length)document.querySelector('[data-challenge]').click();
  const question=el('prompt').value;
  assert(question.includes('Which train')&&!el('submit').disabled&&!el('source-reader').open,'Sample must open ready to send');
  for(const [price,total] of [['18','54'],['27','81']]){
    if(transcript.length){
      el('source-chips').lastElementChild.click();el('reader-options').open=true;
      const picker=el('document-file'),click=picker.click;picker.click=()=>{};
      try{el('reader-replace').click();}finally{picker.click=click;}
      const transfer=new DataTransfer();
      transfer.items.add(new File(['Train,Single fare per person (GBP)\nJuniper,27\nRowan,12'],'Fares.csv'));
      picker.files=transfer.files;picker.dispatchEvent(new Event('change'));
      await wait(()=>el('source-reader').open&&!el('prompt').disabled);
      el('reader-close').click();el('prompt').value=question;el('prompt').dispatchEvent(new Event('input'));
    }
    el('submit').click();
    await wait(()=>!el('prompt').disabled);
    const msg=el('log').lastElementChild,answer=msg.querySelector(':scope > .answer')?.textContent;
    const tools=[...msg.querySelectorAll('.tool-receipt')].map(n=>n.textContent);
    const links=[...msg.querySelectorAll('.answer .doc-citation')];
    const row={price,total,answer,tools,citations:links.map(n=>n.textContent)};
    console.log(JSON.stringify(row));
    assert(!tools.some(s=>s.startsWith('Wikipedia search')),'Train question searched Wikipedia '+JSON.stringify(row));
    assert(!msg.querySelector('.wiki-sources'),'Unrelated encyclopedia sources in a file answer');
    for(const name of ['Itinerary.txt','Fares.csv'])assert(tools.some(s=>s.startsWith('File read')&&s.includes(name)),'Missing read of '+name+' '+JSON.stringify(row));
    assert(tools.some(s=>s.startsWith('Calculator')&&s.includes(total)),'Missing calculator result '+JSON.stringify(row));
    assert(answer?.includes('Juniper')&&answer.includes(total),'Wrong train or total '+JSON.stringify(row));
    for(const name of ['Fares.csv','Itinerary.txt']){
      const link=links.find(n=>n.textContent.includes(name)&&n.textContent.includes(name==='Fares.csv'?'Row 2':'Line 3'));assert(link,'Missing citation to '+name+' '+JSON.stringify(row));
      link.click();const marked=el('reader-pages').querySelector('[data-highlight]');
      assert(marked?.textContent.includes(name==='Fares.csv'?price:'Juniper'),'Citation target '+marked?.textContent);
      el('reader-close').click();await wait(()=>!el('source-reader').open);
    }
    firstVerifiedMs??=Math.round(performance.now()-elapsedStart);
    transcript.push(row);
  }
  observer.disconnect();
  assert(streamedCitation,'No clickable document citation appeared during generation');
  const old=el('log').querySelector('.message[data-role=assistant] .doc-citation[title*="Fares.csv"]');
  old.click();assert(el('prior-source').innerText.includes('Earlier source'),'Old revision missing');
  assert(el('reader-pages').querySelector('[data-highlight]').textContent.includes('18'),'Old price changed');
  el('reader-close').click();
  el('chat-art').click();await wait(()=>el('inspect-facts').textContent.includes('Complete'));
  const inspector=el('inspect-facts').innerText;
  assert(!el('inspect-replay').hidden,'No decoder replay');
  el('inspect-play').click();await wait(()=>Number(el('inspect-position').value)>0);el('inspect-close').click();
  assert(/tokens evaluated in \d+ ms/.test(inspector)&&/\d+ ms · (browser paint|visible frame estimate)/.test(inspector),'Inspector missing observed prompt or visible answer timing '+inspector);
  return {thinking,transcript,inspector,streamedCitation,firstVerifiedMs,elapsedMs:Math.round(performance.now()-elapsedStart)};
}

export async function checkDocumentCases(){
  const el=id=>document.getElementById(id);
  const assert=(test,message)=>{if(!test)throw Error(message);};
  const wait=async test=>{
    const start=performance.now();
    while(!test()){if(performance.now()-start>180000)throw Error('Document test timed out · '+el('status').textContent);await new Promise(r=>setTimeout(r,50));}
  };
  const report=[];
  const ready=()=>!el('prompt').disabled;
  function reset(){if(!el('reset').disabled)el('reset').click();}
  async function attach(files,cancel=false){
    const d=new DataTransfer();for(const f of files)d.items.add(f);
    el('document-file').files=d.files;el('document-file').dispatchEvent(new Event('change'));
    if(cancel)el('cancel-attachment').click();
    await wait(ready);
  }
  const txt=(name,text)=>new File([text],name,{type:'text/plain'});
  async function ask(text){
    el('prompt').value=text;el('chat-form').requestSubmit();await wait(ready);
    const msg=el('log').lastElementChild;
    return {answer:msg.querySelector(':scope > .answer')?.textContent??'',citations:[...msg.querySelectorAll('.answer .doc-citation')].map(n=>n.textContent),tools:[...msg.querySelectorAll('.tool-receipt')].map(n=>n.textContent),evidence:[...msg.querySelectorAll('.activity pre')].map(n=>n.textContent)};
  }
  const guideSteps=[
    ['Tap your username','Tap on your username within any ModelMill screen.'],
    ["Tap 'Invite users'","Tap on 'Invite users' from within the dropdown menu."],
    ['Enter&nbsp; email address','Enter the&nbsp;email&nbsp;address of the person you wish to invite to ModelMill.'],
    ["Click on 'Invite to' and select option","Tap on 'Invite to' to expand the list of accounts, labs, or projects you have permission to invite new users to."],
    ['Select a Role',"Tap on 'Role' to expand the dropdown list of user roles available to your ModelMill account."],
    ['Tap on Create invitation',"Tap on the 'Create invitation' button and an email will be dispatched to the inbox of the person you're inviting."]
  ];
  const originalGuide=['# Invite Users to ModelMill - User Guide','Last updated 17 April 2026',
    ...guideSteps.flatMap(([heading,body],i)=>['## '+(i+1)+'\\. '+heading,body,'!['+heading+'](https://www.literal-labs.ai/images/help/invite-people-modelmill-'+(i+1)+'.avif)']),
    '## Need more help?', "If ‘Invite Users to ModelMill - User Guide’ didn’t answer your question, refer to our [full help centre](/help/)."].join('\n\n');
  for(const thinking of [false,true]){
    reset();el('thinking').checked=thinking;
    await attach([txt('guide.txt',originalGuide)]);
    const guide=await ask('tell me how to invite users into ModelMill');
    assert(guide.tools.some(t=>t.startsWith('File read'))&&guide.citations.length>0,'Missing guide read or citations');
    const steps=[/username/i,/invite users/i,/email/i,/invite to|account.{0,40}project/i,/role/i,/create invitation/i];
    const response=el('log').lastElementChild.querySelector(':scope > .answer').cloneNode(true);
    response.querySelectorAll('button').forEach(button=>button.remove());
    let remaining=response.textContent.split(/\bLine \d+:|\n#{1,6} (?:Retrieved |Source )/i)[0];
    for(const step of steps){const m=step.exec(remaining);assert(m,'Incomplete or out-of-order guide '+JSON.stringify(guide));remaining=remaining.slice(m.index+m[0].length);}
    reset();
    await attach([txt('Notice A.txt','Cedar workshop starts on 14 May.'),txt('Notice B.txt','Cedar workshop starts on 18 May.')]);
    const conflict=await ask('On what date does the Cedar workshop start? Use my notices.');
    assert(conflict.tools.filter(t=>t.startsWith('File read')).length===2&&/14/.test(conflict.answer)&&/18/.test(conflict.answer)&&/conflict|different|disagree|discrepan|inconsisten|contradict|unclear|confirm/i.test(conflict.answer),'Conflict lost '+JSON.stringify(conflict));
    assert(conflict.citations.some(c=>c.includes('Notice A'))&&conflict.citations.some(c=>c.includes('Notice B')),'Conflict needs both sources');
    const missing=await ask('What is the exact room number for the Cedar workshop?');
    assert(/no |not |missing|unspecified|unavailable|neither|cannot|do[n’']t/i.test(missing.answer)&&!/room (?:number )?\d+/i.test(missing.answer),'Invented a room '+missing.answer);
    el('log').querySelector('.inspect-reply').click();
    assert(el('inspect-intro').textContent==='On what date does the Cedar workshop start? Use my notices.','Earlier inspector opened a different reply');
    el('inspect-close').click();
    el('local-tools').click();const off=await ask('Reply with the word hello.');
    assert(!off.tools.length&&!off.citations.length,'Tools ran while disabled');
    report.push({thinking,guide,conflict,missing,off});
  }
  reset();
  const original=txt('Saved.txt','Keep me in this chat.');
  await attach([original]);
  await attach([txt('Second.txt','Do not partially attach me.'),new File([new Uint8Array([255,254,0])],'Unreadable.txt')]);
  assert(!el('attachment-error').hidden&&el('source-chips').childElementCount===1,'Partial import after failure');
  await attach([txt('Cancelled.txt','Cancelled selection')],true);
  assert(el('source-chips').childElementCount===1&&el('document-hint').textContent.includes('cancelled'),'Cancelled read changed source set');
  return {turns:report,failedImport:'atomic',cancelledImport:'original preserved'};
}

export async function checkDocumentPreviews(){
  const el=id=>document.getElementById(id);
  const wait=async test=>{const end=Date.now()+20000;while(!test()){if(Date.now()>end)throw Error('Preview timed out · '+el('attachment-error').textContent+' · '+el('pdf-status').textContent+' '+el('pdf-status').title);await new Promise(r=>setTimeout(r,50));}};
  const assert=(test,message)=>{if(!test)throw Error(message);};
  if(!el('reset').disabled)el('reset').click();
  const {zipSync,strToU8}=await import('./assets/fflate.mjs');
  function pdfFixture(){
    const texts=['The meeting begins at ten.','Departure platform is Seven.'];
    const objects=['<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>'];
    texts.forEach((_,i)=>objects.push('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 360 180] /Resources << /Font << /F1 5 0 R >> >> /Contents '+(6+i)+' 0 R >>'));
    objects.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
    texts.forEach(text=>{const cmd='BT /F1 16 Tf 25 105 Td ('+text+') Tj ET';objects.push('<< /Length '+cmd.length+' >>\nstream\n'+cmd+'\nendstream');});
    let data='%PDF-1.4\n';const offsets=[0];
    objects.forEach((obj,i)=>{offsets.push(data.length);data+=(i+1)+' 0 obj\n'+obj+'\nendobj\n';});
    const xref=data.length;data+='xref\n0 '+offsets.length+'\n0000000000 65535 f \n'+offsets.slice(1).map(n=>String(n).padStart(10,'0')+' 00000 n \n').join('');
    return data+'trailer\n<< /Size '+offsets.length+' /Root 1 0 R >>\nstartxref\n'+xref+'\n%%EOF\n';
  }
  const w='http://schemas.openxmlformats.org/wordprocessingml/2006/main',o='urn:oasis:names:tc:opendocument:xmlns:text:1.0';
  const docx=zipSync({'word/document.xml':strToU8('<w:document xmlns:w="'+w+'"><w:body><w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Travel notes</w:t></w:r></w:p><w:p><w:r><w:t>Follow the east exit.</w:t></w:r></w:p><w:tbl><w:tr><w:tc><w:p><w:r><w:t>Gate</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Side</w:t></w:r></w:p></w:tc></w:tr><w:tr><w:tc><w:p><w:r><w:t>Cedar</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>East</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:body></w:document>')});
  const odt=zipSync({'content.xml':strToU8('<doc xmlns:text="'+o+'"><text:h text:outline-level="2">Arrival</text:h><text:p>Meet at reception.</text:p><table xmlns="urn:oasis:names:tc:opendocument:xmlns:table:1.0"><table-row><table-cell><text:p>Desk</text:p></table-cell></table-row><table-row><table-cell><text:p>Lobby</text:p></table-cell></table-row></table></doc>')});
  async function attach(files){
    const d=new DataTransfer();for(const f of files)d.items.add(f);el('document-file').files=d.files;el('document-file').dispatchEvent(new Event('change'));
    await wait(()=>!el('prompt').disabled);assert(el('attachment-error').hidden,el('attachment-error').textContent);
  }
  const file=(name,body)=>new File([body],name);
  const close=async()=>{el('reader-close').click();await wait(()=>!el('source-reader').open);};
  const open=name=>[...el('source-chips').children].find(b=>b.textContent.endsWith(name)).click();
  await attach([file('Schedule.pdf',pdfFixture()),file('Directions.docx',docx),file('Arrival.odt',odt),file('Plan.tsv','Name\tNote\nJuniper\t"Gate A\nUpper floor"'),file('Long.txt',Array.from({length:160},(_,i)=>'Entry '+(i+1)).join('\n'))]);
  el('prompt').value='Keep this unfinished draft';
  open('Directions.docx');assert(el('reader-edit').hidden,'Word preview offered lossy editing');assert(el('reader-pages').querySelector('strong')?.textContent==='Travel notes','Word heading lost');assert(el('reader-pages').querySelector('table tbody td')?.textContent==='Cedar','Word table lost');await close();
  open('Arrival.odt');assert(el('reader-pages').querySelector('strong')?.textContent==='Arrival','ODT heading lost');assert(el('reader-pages').querySelector('table tbody td')?.textContent==='Lobby','ODT table lost');await close();
  open('Plan.tsv');assert(el('reader-pages').querySelector('tbody tr td:last-child').textContent==='Gate A\nUpper floor','Multiline table row split');
  const experimental=new URLSearchParams(location.search).get('documentEditor')==='1';
  if(experimental){
    el('reader-edit').click();
    await wait(()=>el('reader-fields').querySelector('.ProseMirror td p'));
    const service=el('reader-fields').querySelector('.ProseMirror td p');
    const selection=getSelection(),range=document.createRange();range.selectNodeContents(service);selection.removeAllRanges();selection.addRange(range);
    document.execCommand('insertText',false,'Cedar');
    await wait(()=>!el('reader-undo').disabled);
    el('reader-undo').click();assert(service.textContent==='Juniper','Cell undo failed');
    el('reader-redo').click();assert(service.textContent==='Cedar','Cell redo failed');
    await attach([file('New.txt','Another source')]);
    assert(el('source-reader').open&&service.textContent==='Cedar'&&!el('source-chips').textContent.includes('New.txt'),'Attaching a file discarded an unsaved edit');
    el('reader-save').click();await wait(()=>!el('source-reader').open);
    open('Plan.tsv');assert(el('reader-pages').querySelector('tbody tr td:last-child').textContent==='Gate A\nUpper floor','Editing another cell erased a line break');await close();
  }else{assert(el('reader-edit').hidden,'Editor exposed in normal chat');await close();}
  open('Long.txt');el('reader-next').click();el('reader-pages').scrollTop=100;const top=el('reader-pages').scrollTop;await close();
  open('Long.txt');assert(el('reader-range').textContent.startsWith('49–96')&&el('reader-pages').scrollTop===top,'Lost reading position');await close();
  if(experimental){
    open('Long.txt');el('reader-edit').click();
    await wait(()=>el('reader-fields').querySelector('.ProseMirror p'));document.execCommand('insertText',false,'Local draft ');
    await wait(()=>!el('reader-undo').disabled);el('reader-discard').click();
    assert(!el('reader-pages').textContent.includes('Local draft'),'Discard saved a text edit');await close();
  }
  await attach([file('Notes.md','# Example')]);open('Notes.md');assert(el('reader-edit').hidden===!experimental,'Unexpected Markdown editing state');await close();
  open('Schedule.pdf');assert(el('reader-edit').hidden,'Original PDF offered lossy editing');assert(el('reader-pages').innerText.includes('Page 2')&&el('reader-pages').innerText.includes('platform'),'Missing PDF text');
  el('pdf-toggle').click();await wait(()=>el('pdf-status').textContent==='Page 1 of 2');
  el('pdf-next').click();await wait(()=>el('pdf-status').textContent==='Page 2 of 2');const c=el('pdf-view').querySelector('canvas');
  assert(c.width>300&&c.height>150,'PDF page failed to render');await close();
  assert(el('prompt').value==='Keep this unfinished draft','Preview erased a draft');
  open('Plan.tsv');
  // Set the file picker through its normal Replace action without opening the OS picker in automation.
  const picker=el('document-file'),click=picker.click;picker.click=()=>{};
  try{el('reader-replace').click();}finally{picker.click=click;}
  await attach([file('Replacement.tsv','Name\tNote\nJuniper\tNew gate')]);
  assert(el('reader-title').textContent==='Replacement.tsv'&&el('reader-pages').textContent.includes('New gate')&&el('reader-meta').textContent.includes(experimental?'Revision 3':'Revision 2'),'Replace did not update the active source');
  el('reader-remove').click();await wait(()=>!el('source-reader').open);
  assert(!el('source-chips').textContent.includes('Replacement'),'Removed source still attached');
  el('reset').click();el('thinking').checked=false;await attach([file('Schedule.pdf',pdfFixture())]);
  el('prompt').value='Quote the sentence about the departure platform and cite the exact source.';el('chat-form').requestSubmit();
  const end=Date.now()+150000;while(el('prompt').disabled){if(Date.now()>end)throw Error('PDF answer timed out');await new Promise(r=>setTimeout(r,75));}
  const answer=el('log').lastElementChild.querySelector('.answer');
  assert(/Seven/i.test(answer?.textContent),'PDF answer missed the platform');
  const cite=Array.from(answer.querySelectorAll('.doc-citation')).find(n=>n.textContent.includes('Page 2'));
  assert(cite,'PDF answer missing page 2 citation: '+answer.textContent);cite.click();
  assert(el('reader-pages').querySelector('[data-highlight]')?.textContent.includes('Seven'),'PDF citation highlighted the wrong text');
  el('pdf-toggle').click();await wait(()=>el('pdf-status').textContent==='Page 2 of 2');
  const image=el('pdf-view').querySelector('canvas'),pixels=image.getContext('2d').getImageData(0,0,image.width,image.height).data;
  let ink=0,highlight=0;
  for(let i=0;i<pixels.length;i+=4){if(pixels[i]<100&&pixels[i+1]<100&&pixels[i+2]<100)ink++;if(pixels[i]-pixels[i+2]>25&&pixels[i]>160)highlight++;}
  assert(ink>10&&highlight>10,'Original PDF needs visible text and a highlighted citation: '+[ink,highlight]);
  await close();
  return {pdfAnswer:answer.textContent,pdfInkPixels:ink,pdfHighlightPixels:highlight,formats:['PDF original and selectable text','DOCX heading','ODT heading','multiline TSV','paginated text'],draftPreserved:true,positionPreserved:true,replaced:true,removed:true};
}
