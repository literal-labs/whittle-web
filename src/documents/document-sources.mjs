// CSV fields can contain commas, newlines and escaped quotes. A citation
// addresses a logical table row even if that row spans several physical lines.
export function parseTable(text,separator){
  const rows=[];let row=[],field='',quoted=false;
  for(let i=0;i<text.length;i++){
    const ch=text[i];
    if(quoted&&ch==='"'&&text[i+1]==='"'){field+='"';i++;continue;}
    if(ch==='"'&&(quoted||field==='')){quoted=!quoted;continue;}
    if(!quoted&&ch===separator){row.push(field);field='';continue;}
    if(!quoted&&(ch==='\n'||ch==='\r')){
      if(ch==='\r'&&text[i+1]==='\n')i++;
      row.push(field);rows.push(row);row=[];field='';continue;
    }
    field+=ch;
  }
  if(quoted)throw Error('A quoted table cell is unfinished. Close its quotation mark and attach the file again.');
  if(field||row.length)rows.push([...row,field]);
  return rows;
}
export function tableText(rows,separator,lineBreak='\n'){
  return rows.map(row=>row.map(cell=>cell.includes(separator)||/["\n\r]/.test(cell)?'"'+cell.replaceAll('"','""')+'"':cell).join(separator)).join(lineBreak);
}
export function documentVersion(name,text,key,revision=1,file){
  const ext=name.split('.').at(-1).toLowerCase(),separator=ext==='csv'?',':ext==='tsv'?'\t':null;
  text=text.replace(/^\uFEFF/,'');
  const records=[];
  if(separator){
    for(const cells of parseTable(text,separator))records.push({number:records.length+1,cells,text:cells.join(' | ')});
  }else{
    let page=0,header=null;
    const lines=text.split(/\r\n|[\r\n]/),rich=['md','docx','odt'].includes(ext);
    const cells=line=>line.trim().replace(/^\||\|$/g,'').split(/(?<!\\)\|/).map(v=>v.trim().replaceAll('\\|','|').replaceAll('\\\\','\\'));
    for(const [i,raw] of lines.entries()){
      const marker=ext==='pdf'&&/^\[Page (\d+)\]$/.exec(raw.trim());
      if(marker){page=Number(marker[1]);continue;}
      if(rich&&raw.includes('|')){
        if(header&&i===header.number)continue; // Markdown separator immediately after the header.
        const next=lines[i+1];
        if(next?.includes('|')&&cells(next).every(c=>/^:?-{3,}:?$/.test(c))){
          header={number:i+1,cells:cells(raw)};
        }
        if(header){records.push({number:i+1,text:raw,cells:cells(raw),header});continue;}
      }
      header=null;if(raw.trim())records.push({number:i+1,text:raw,page});
    }
  }
  if(!records.some(r=>r.text.trim()))throw Error('No readable text. Choose a different file.');
  return {name,text,key,revision,separator,records,ext,file:file??new File([text],name,{type:'text/plain'})};
}
export function recordIndex(doc,number){
  if(!number)return -1;
  const rows=doc.records;
  let lo=0,hi=rows.length-1;
  while(lo<=hi){
    const mid=(lo+hi)>>>1,row=rows[mid];
    if(row.number===number)return mid;
    if(row.number<number)lo=mid+1;else hi=mid-1;
  }
  return -1;
}
export const recordAt=(doc,number)=>doc.records[recordIndex(doc,number)];
export function locationLabel(doc,record){
  return record.page?'Page '+record.page+' · line '+record.number:(doc.separator?'Row ':'Line ')+record.number;
}
const stop=new Set('a the of and to in is it my do how for which where at by tell from as will me with i what on does an file and or before can this are please use'.split(' '));
// A topical question or a fully specified task may be independent of an
// attachment. Compare against the text actually read, excluding citation labels.
export function useFileEvidence(question,excerpts,topic){
  if(/\b(?:file|attachment|notes?|document|spreadsheet|table|itinerary|schedule|according to|summari[sz]e)\b/i.test(question))return true;
  const independent=topic||/^\s*(?:if|suppose|assuming|imagine)\b/i.test(question)||
    /\b(?:use|call) (?:the )?(?:calculator|clock|current_time|word_count)\b/i.test(question);
  if(!independent)return true;
  const words=text=>text.toLowerCase().match(/[\p{L}\p{N}]+/gu)??[];
  const content=new Set(words(excerpts.join(' ')));
  return words(question).some(word=>word.length>2&&!stop.has(word)&&content.has(word));
}
// Ticket identifiers may be printed under a different regional label.
export function ticketFieldTerms(question){
  if(/\band\b|[;\n]/i.test(question))return [];
  const field=/^\s*(?:which|what)\s+(?:train\s+)?(carriage|coach|platform)\b/i.exec(question)?.[1]?.toLowerCase();
  if(field==='platform')return ['platform','platforms','track','tracks','boarding gate'];
  if(field)return ['carriage','carriages','coach','coaches','railcar','car','cars'];
  return [];
}
export function missingTicketField(terms,excerpts){
  if(!terms.length)return false;
  const records=excerpts.join('\n');
  const travel=/\b(?:train|railway|departs?|departure|timetable|railcard)\b/i.test(records);
  return travel&&!new RegExp('\\b(?:'+terms.join('|')+')\\b','i').test(records);
}
export function selectPassages(doc,question,budget){
  const terms=[...new Set(question.toLowerCase().match(/[\p{L}\p{N}]+/gu)??[])].filter(w=>!stop.has(w)).slice(0,24);
  const choices=doc.records.filter(r=>r.text.trim()&&!/^!\[.*?\]\(/.test(r.text));
  const clean=s=>s.replaceAll('&nbsp;',' ').replaceAll('\\.','.').replace(/\[([^\]]+)\]\([^)]+\)/g,'$1');
  const make=r=>{
    const label=locationLabel(doc,r);
    const text=clean(r.text);
    let start=0;
    if(text.length>500){const at=terms.map(w=>text.toLowerCase().indexOf(w)).filter(n=>n>=0);if(at.length)start=Math.max(0,Math.min(...at)-100);}
    const excerpt=(start?'…':'')+text.slice(start,start+500)+(start+500<text.length?'…':'');
    return {number:r.number,excerpt,line:'['+doc.key+':'+r.number+'] '+label+': '+excerpt};
  };
  const selected=new Map();let used=0;
  function take(i){
    if(!choices[i]||selected.has(i))return;
    const passage=make(choices[i]);if(used+passage.line.length+1>budget)return;
    selected.set(i,passage);used+=passage.line.length+1;
  }
  if(choices.length<100 && choices.reduce((n,r)=>n+Math.min(r.text.length,500)+35,0)<=budget){
    choices.forEach((_,i)=>take(i));
  }else{
    take(0);
    // Common words in a timetable can outnumber the one service name that
    // identifies the answer. Weight each query word by its rarity in this file.
    const index=new Map(terms.map((word,i)=>[word,i])),frequency=new Uint32Array(terms.length);
    const masks=new Uint32Array(choices.length);
    for(const [i,r] of choices.entries()){
      let mask=0;
      for(const match of r.text.toLowerCase().matchAll(/[\p{L}\p{N}]+/gu)){
        const bit=index.get(match[0]);if(bit===undefined||mask&(1<<bit))continue;
        mask|=1<<bit;frequency[bit]++;
      }
      masks[i]=mask;
    }
    const weights=terms.map((_,i)=>Math.log1p(choices.length/(1+frequency[i])));
    const best=[];
    for(const [i,mask] of masks.entries()){
      if(!mask)continue;
      let score=0;
      for(let bits=mask;bits;bits&=bits-1)score+=weights[31-Math.clz32(bits&-bits)];
      if(best.length===10&&score<=best.at(-1).score)continue;
      best.push({i,score});best.sort((a,b)=>b.score-a.score||a.i-b.i);if(best.length>10)best.pop();
    }
    for(const {i} of best)take(i);
    for(const {i} of best){take(i-1);take(i+1);}
    for(let i=1;i<Math.min(choices.length,30);i++)take(i);
  }
  return [...selected].sort((a,b)=>a[0]-b[0]).map(([,passage])=>passage);
}
export const trainQuestion='Which train gets me there before my meeting, and what will it cost for three people?';
export const trainFiles=[
  {name:'Itinerary.txt',text:'Journey to York\nOur meeting in York starts at 10:00. We need to arrive before it begins.\nJuniper train departs at 08:05 and arrives in York at 09:35.\nRowan train departs at 09:10 and arrives in York at 10:15.'},
  {name:'Fares.csv',text:'Train,Single fare per person (GBP)\nJuniper,18\nRowan,12'}
];

// A per-person or per-unit column and an explicit quantity give the browser
// enough information to run exact multiplication for each candidate row. The
// model still selects the relevant option from the other documents.
export const comparesRevisions=text=>/\b(?:chang(?:ed|es)|revis(?:ed|ion)|replac(?:ed|ement)|difference|previous (?:version|price)|before and after)\b/i.test(text);
export const newSubject=text=>/^\s*(?:new (?:topic|question)|unrelated(?: question)?|separate question|switching (?:topics|gears)|change of subject)\s*[:.,!?—–-]\s*/i.exec(text)?.[0]??'';

// Carry quantities only through a pricing conversation and only from user input.
export function pricingContext(messages,question){
  if(messages.length<2||newSubject(question))return question;
  const prior=[];
  for(const m of messages.slice(0,-1).reverse()){
    if(m.role!=='user')continue;
    if(newSubject(m.content)||prior.length===4)break;
    prior.push(m.content);
  }
  const pricing=/\b(?:cost|total|price|fare|pay|budget)\b|how much/i;
  if(!prior.some(q=>pricing.test(q)))return question;
  const quantity=/\b(\d{1,5}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\s+(?:of us|people|passengers?|tickets?|adults?|guests?)\b/i;
  const n=quantity.exec(question)?.[1];
  if(n&&!pricing.test(question))return 'Total cost for '+n+' people';
  if(!n&&comparesRevisions(question)){
    const earlier=prior.map(q=>quantity.exec(q)?.[1]).find(Boolean);
    if(earlier)return 'Total cost for '+earlier+' people';
  }
  return question;
}
// Compare explicitly stated same-day clock times. Leave ambiguous timetables
// (multiple deadlines, dates, zones or overnight arrivals) to the user.
export function arrivalComparisons(passages){
  if(passages.some(p=>/\b(?:overnight|next day|tomorrow|midnight|UTC|GMT|BST|EST|PST|am|pm|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)\b|\d{4}-\d\d-\d\d/i.test(p.excerpt)))return [];
  const deadlines=[],arrivals=[];
  const minutes=(h,m)=>Number(h)*60+Number(m);
  for(const p of passages){
    const deadline=/\b(?:reach|arrive|get to)\b[^.!?\n]{0,60}?\b(by|before)\s+([01]?\d|2[0-3]):([0-5]\d)\b/i.exec(p.excerpt);
    if(deadline)deadlines.push({time:minutes(deadline[2],deadline[3]),label:deadline[2]+':'+deadline[3],marker:p.marker});
    const pair=/\b(?:depart(?:s|ure)?|leaves)\s*(?:at\s*)?([01]?\d|2[0-3]):([0-5]\d).*?\barriv(?:es|al)\s*(?:at\s*)?([01]?\d|2[0-3]):([0-5]\d)/i.exec(p.excerpt);
    if(pair){
      const time=minutes(pair[3],pair[4]);if(time<minutes(pair[1],pair[2]))return [];
      arrivals.push({time,label:pair[3]+':'+pair[4],marker:p.marker});
    }
  }
  if(deadlines.length!==1)return [];
  const d=deadlines[0];
  return arrivals.map(a=>'Deadline '+d.label+' '+d.marker+'. Arrival '+a.label+' is '+(a.time===d.time?'at the deadline':Math.abs(a.time-d.time)+' minutes '+(a.time<d.time?'early':'late'))+' '+a.marker+'.');
}
export function tableCalculations(doc,passages,question){
  const quantities=['zero','one','two','three','four','five','six','seven','eight','nine','ten','eleven','twelve'];
  if(!/\b(?:cost|total|price|fare|pay|spend|charge|budget|amount)\b|how much/i.test(question))return [];
  const amounts=[...question.matchAll(/\b(\d{1,5}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\s+(people|persons?|passengers?|travell?ers?|tickets?|guests?|attendees?|adults?|children|items?|units?)\b/gi)];
  if(amounts.length!==1)return [];
  const [,value,unit]=amounts[0],quantity=/^\d+$/.test(value)?Number(value):quantities.indexOf(value.toLowerCase());
  const units=/^(items?|units?)$/i.test(unit)?/\b(per (?:item|unit)|unit (?:price|cost)|each)\b/i:
    /\b(per (?:person|travell?er|passenger|guest|attendee|ticket|seat)|single (?:ticket|fare)|each)\b/i;
  const calls=[];
  for(const passage of passages){
    const row=recordAt(doc,passage.number),header=row.header??(doc.separator?doc.records[0]:null);
    if(!header||row.number===header.number)continue;
    const headers=header.cells;
    const columns=headers.map((h,i)=>/\b(?:cost|price|fare|rate)\b/i.test(h)&&units.test(h)?i:-1).filter(i=>i>=0);
    for(const i of columns){
      const amount=/^(?:[$£€]|[A-Z]{3}\s+)?((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{1,4})?)(?:\s+[A-Z]{3})?$/.exec(row.cells[i]?.trim()??'');
      if(amount)calls.push({expression:amount[1].replaceAll(',','')+' * '+quantity,source:doc.key+':'+row.number,description:row.cells[0]+' · '+headers[i]});
      if(calls.length>=8)return calls;
    }
  }
  return calls;
}

export function findPassages(doc,query){
  const phrase=query.trim().toLowerCase(),hits=[];
  if(!phrase||phrase.length>256)throw Error('Search for a phrase of 1–256 characters.');
  for(const r of doc.records){
    const at=r.text.toLowerCase().indexOf(phrase);if(at<0)continue;
    const start=Math.max(0,at-85),end=Math.min(r.text.length,at+phrase.length+110);
    const excerpt=(start?'…':'')+r.text.slice(start,end)+(end<r.text.length?'…':'');
    hits.push({number:r.number,excerpt,line:'['+doc.key+':'+r.number+'] '+locationLabel(doc,r)+': '+excerpt});
    if(hits.length>=5)break;
  }
  return hits;
}

// Start with the current question and its evidence, then add complete recent
// turns. Historical passages and tool calls can occupy much more space than
// the user-visible exchange, especially after several document revisions.
export function fitDocumentHistory(messages,encode,limit){
  let first=messages.length-1,tokens=encode(messages.slice(first));
  while(first>=2&&messages[first-1].role==='assistant'&&messages[first-2].role==='user'){
    const candidate=encode(messages.slice(first-2));
    if(candidate.length>limit)break;
    tokens=candidate;first-=2;
  }
  return {tokens,omitted:first};
}
