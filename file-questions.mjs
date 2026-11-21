// Derive prompts from bounded local text. No inference or network request is
// needed to show the choices, and file text is rendered using textContent.
function label(value,limit=55){
  const s=String(value??'').replace(/\s+/g,' ').trim();
  return s&&s.length<=limit&&!/[<>{}\x00-\x1f]/.test(s)?s:'';
}
function questionsFor(doc){
  const records=doc.records.slice(0,80);
  const name=label(doc.name,80)||'this file';
  const questions=[];
  const add=text=>{if(!questions.includes(text))questions.push(text);};
  const first=records[0],row=records.find((r,i)=>i>0&&r.cells?.length>1);
  if(first?.cells&&row){
    const item=label(row.cells[0]);
    if(item)for(let i=1;i<Math.min(first.cells.length,8);i++){
      const field=label(first.cells[i]);
      if(!field||!row.cells[i]?.trim())continue;
      if(/^(?:dep(?:art(?:s|ure)?)?|leaves)(?: time)?$/i.test(field))add('When does '+item+' depart?');
      else if(/^(?:arr(?:iv(?:es|al))?)(?: time)?$/i.test(field))add('When does '+item+' arrive?');
      else add('What does “'+field+'” show for '+item+'?');
    }
  }
  const content=records.map(r=>r.text.slice(0,350)).join('\n');
  if(/\b(?:amount due|total due|balance due|invoice total)\b/i.test(content))add('How much is due on this invoice?');
  if(/\b(?:due date|payment due|pay(?:ment)? by|due on)\b/i.test(content))add('When is payment due?');
  for(const r of records){
    const field=label(/^\s*(?:[-*]\s*)?([\p{L}][\p{L}\p{N} /()-]{1,36}?)\s*:\s*\S/u.exec(r.text)?.[1]);
    if(field)add('What does '+name+' list for “'+field+'”?');
  }
  const owner=/(?:^|\n)(?:[-*]\s+)?([\p{Lu}][\p{L}'’-]+(?: [\p{Lu}][\p{L}'’-]+)?) (?:will|agreed to|is responsible for)\s/um.exec(content)?.[1];
  if(owner)add('What will '+owner+' do?');
  if(/\b(?:depart(?:s|ure)?|leaves)\b/i.test(content)&&/\d[:.]\d{2}/.test(content))add('What departure times does '+name+' give?');
  if(/\b(?:deadline|no later than|due by|by (?:Monday|Tuesday|Wednesday|Thursday|Friday))\b/i.test(content))add('What deadline is given in '+name+'?');
  for(const r of records){
    const heading=label(/^#{1,6}\s+(.+)/.exec(r.text)?.[1]);
    if(heading)add('What does the file say about “'+heading+'”?');
  }
  add('What is the main point of '+name+'?');
  add('Which line in '+name+' would be most useful to quote, and why?');
  return questions;
}
export function fileQuestions(documents){
  const choices=documents.slice(-2).reverse().map(questionsFor);
  const first=choices.map(q=>q[0]);
  return [...new Set([...first,...choices.flat()])].slice(0,2);
}
