import {documentVersion,recordAt,selectPassages,ticketFieldTerms,missingTicketField,useFileEvidence,tableCalculations,pricingContext,arrivalComparisons,newSubject,findPassages,fitDocumentHistory} from './src/documents/document-sources.mjs';
import {wikipediaIntent} from './src/wikipedia/wikipedia.mjs';
import {autoEngine} from './src/runtime/device.mjs';
import {ownedMemory} from './bench/memory.mjs';
import {PromptBatch} from './kernels/prefill.mjs';
import {loadModel} from './src/runtime/model.mjs';
import {ResidentSession,prepareResident} from './kernels/resident.mjs';
import {DeviceKernels} from './kernels/webgpu.mjs';
import {BatchedProjections} from './kernels/batch.mjs';
import {Session,BatchedSession} from './src/runtime/forward.mjs';
import {chatPrompt} from './src/runtime/tokenizer.mjs';
import {splitReply,runTool,searchDocument,readAttachedDocument,safeToolText,getToolSystem,wikipediaResult,withWikipediaEvidence} from './src/chat/chat-tools.mjs';
import {generateTokens, greedy} from './src/runtime/inference.mjs';
import {presetSettings,promptForToday,withoutTools,sampleToken,phaseSettings,seededRandom,randomSeed,closeThought,closeThoughtWithTools} from './src/chat/chat-settings.mjs';
import {repeatedTail} from './src/chat/repetition.mjs';
import {runWorkload} from './bench/workloads.mjs';

let model, session, previousTurn, evaluated = [], stopped = false, shownAtStop, busy = false, engine;
const context = 8192;
const send = (type, payload = {}) => {
  if((type==='done'||type==='error')&&decoderTrace){
    postMessage({type:'decoderTrace',...decoderTrace});decoderTrace=null;
  }
  postMessage({type,...payload});
};
let decoderTrace;
function prefilled(stats){send('promptTrace',stats);}
function verified(draft,accepted,target,keep){
  decoderTrace.drafted+=draft.length;decoderTrace.accepted+=accepted;
  if(decoderTrace.steps.length<12){
    const decoder=new TextDecoder('utf-8',{fatal:true});
    const decode=ids=>ids.map(id=>{
      const bytes=model.tokenizer.bytes(id);let text;
      try{text=decoder.decode(bytes);}catch{text='0x'+Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('');}
      return {id,text:text||model.tokenizer.pieces[id]};
    });
    decoderTrace.steps.push({proposed:decode(draft),accepted,delivered:decode(target.slice(0,keep))});
  }
}
function newSession(capacity=context) { if(model.resident)return new ResidentSession(model,capacity);
  return model.batched ? new BatchedSession(model) : new Session(model); }
function dropSession() { session?.dispose?.(); session = null; evaluated = []; }
const sourceCache=new Map();
function reset() { dropSession();previousTurn=null;sourceCache.clear(); }
function check() { if (stopped) throw new DOMException('Stopped', 'AbortError'); }

async function generate(messages,maxTokens=256) {
  // The evaluated stream includes the assistant's no-thinking prefix and its
  // original BPE boundaries. Append to that exact history when the UI agrees.
  const follows=previousTurn && !previousTurn.mode && messages.length===previousTurn.messages.length+1 &&
    previousTurn.messages.every((m,i)=>m.role===messages[i].role && m.content===messages[i].content);
  const ids=follows?previousTurn.tokens.concat(model.tokenizer.encode('<|im_end|>\n'+chatPrompt([messages.at(-1)]))):
    model.tokenizer.encode(chatPrompt(messages));
  if (ids.length >= context) throw Error('This conversation fills the 8,192-token context. Start a new chat or shorten the message.');
  if (!session || evaluated.length >= ids.length || evaluated.some((id,i)=>id!==ids[i])) {
    dropSession();
    session = newSession();
  }
  const decoder = new TextDecoder();
  const limit = Math.min(maxTokens, context - ids.length);
  let count=0,text='';
  const delivered=[];
  function piece(value){text+=value;send('piece',{text:value,count});}
  function remember(shown){
    previousTurn={messages:[...messages,{role:'assistant',content:shown?.text??text}],
      tokens:ids.concat(shown?delivered.slice(0,shown.count):delivered)};
  }
  let result;
  try{
    result=await generateTokens(session, ids, evaluated.length, limit, {
    check,
    verified,prefilled,
    before(i,total) { check(); send('status',{text:'Reading prompt · '+(i+1)+' / '+total}); },
    evaluated(id) { evaluated.push(id); },
    token(id,n,eos) {
      if (!eos) {
        count = n;
        delivered.push(id);piece(decoder.decode(model.tokenizer.bytes(id),{stream:true}));
      }
    },
  });
  }catch(e){
    if(e.name!=='AbortError')throw e;
    const tail=decoder.decode();if(tail)piece(tail);
    if(shownAtStop?.text??text)remember(shownAtStop);else dropSession();
    send('done',{reason:'Stopped',text:'Stopped'});return;
  }
  const tail=decoder.decode();if(tail)piece(tail);
  remember();
  send('done',{reason:result.reason==='eos' ? 'Complete' : (limit===maxTokens ? 'Reply limit reached' : 'Context full'),
    count, seconds:result.decodeMs/1000});
}

async function readDocumentSet(documents,question,pricing,fieldTerms){
  const evidence=[],calculations=[],procedures=[],excerpts=[],timingRows=[],tableHeaders=[],tables=new Map(),totals=new Map(),changes=[];
  const comparing=documents.some(d=>d.historical);
  const budget=Math.min(3600,Math.floor(9600/documents.length));
  for(const [i,doc] of documents.entries()){
    const call={round:-2,index:i,name:'read_document',automatic:true,args:{file:doc.name,revision:doc.revision}};
    send('toolStart',call);
    try{
      let version=sourceCache.get(doc.key);
      if(!version||version.revision!==doc.revision){
        version=documentVersion(doc.name,await doc.file.text(),doc.key,doc.revision,doc.file);
        sourceCache.set(doc.key,version);
      }
      const passages=selectPassages(version,[question,...fieldTerms].join(' '),budget);
      if(version.separator&&passages[0]?.number===version.records[0].number){
        tableHeaders.push(safeToolText(doc.name+' ['+doc.key+':'+passages[0].number+']: '+passages[0].excerpt));
      }
      if(comparing&&version.separator){
        const rows=passages.filter(p=>p.number!==version.records[0].number&&!p.excerpt.includes('…')).map(p=>recordAt(version,p.number));
        const counts=new Map(rows.map(r=>[r.cells[0],0]));
        for(const r of version.records.slice(1))if(counts.has(r.cells[0]))counts.set(r.cells[0],counts.get(r.cells[0])+1);
        tables.set(doc.key,{head:version.records[0].cells,rows:rows.filter(r=>counts.get(r.cells[0])===1)});
      }
      excerpts.push(...passages.map(p=>p.excerpt));
      if(!doc.historical)timingRows.push(...passages.map(p=>({excerpt:p.excerpt,marker:'['+doc.key+':'+p.number+']'})));
      const complete=version.records.length===passages.length&&passages.every(p=>!p.excerpt.startsWith('…')&&!p.excerpt.endsWith('…'));
      const result=(doc.historical?'Earlier copy of ':'')+doc.name+' · revision '+doc.revision+' · '+(complete?'complete text':'selected passages')+'\n'+passages.map(p=>p.line).join('\n');
      send('documentHits',{hits:[{key:doc.key,passages}]});
      send('tool',{...call,result});evidence.push(safeToolText(result));
      if(/\b(?:how|steps|instructions|procedure)\b/i.test(question)){
        const headings=passages.map(p=>({number:p.number,step:/^#{1,6}\s+(\d+)[.)]\s/.exec(p.excerpt)})).filter(h=>h.step);
        if(headings.length>1&&headings.every((h,i)=>Number(h.step[1])===i+1)){
          procedures.push(headings.map(h=>'['+doc.key+':'+h.number+']').join(', '));
        }
      }
      calculations.push(...tableCalculations(version,passages,pricing));
      // Let Stop run between documents, including when a cached file is large.
      await new Promise(resolve=>setTimeout(resolve,0));check();
    }catch(e){if(e.name!=='AbortError')send('tool',{...call,result:e.message,failed:true});throw e;}
  }
  for(const [index,calculation] of calculations.entries()){
    const args={expression:calculation.expression};
    const call={round:-3,index,name:'calculator',automatic:true};
    send('toolStart',call);
    const result=runTool({name:'calculator',args});
    send('tool',{...call,args:{...args,source:'['+calculation.source+'] '+calculation.description},result});
    if(comparing)totals.set(calculation.source+'|'+calculation.description,result);
    evidence.push('Calculator result for '+safeToolText(calculation.description)+' ['+calculation.source+']: '+result);
  }
  for(const prior of documents.filter(d=>d.historical)){
    const old=tables.get(prior.key),current=tables.get(prior.currentKey);
    if(!old||!current||JSON.stringify(old.head)!==JSON.stringify(current.head))continue;
    for(const row of current.rows){
      const matches=old.rows.filter(r=>r.cells[0]===row.cells[0]);
      if(matches.length!==1)continue;
      const before=matches[0],a=prior.key+':'+before.number,b=prior.currentKey+':'+row.number;
      for(let col=1;col<current.head.length&&changes.length<16;col++){
        if(before.cells[col]===row.cells[col])continue;
        const label=row.cells[0]+' · '+current.head[col];
        const field=safeToolText(label);
        changes.push(field+' changed from '+safeToolText(before.cells[col]??'')+' ['+a+'] to '+safeToolText(row.cells[col]??'')+' ['+b+'].');
        const oldTotal=totals.get(a+'|'+label),newTotal=totals.get(b+'|'+label);
        if(oldTotal&&newTotal)changes.push('Group total for '+safeToolText(row.cells[0])+': earlier '+oldTotal+' ['+a+']. Current '+newTotal+' ['+b+'].');
      }
    }
  }
  if(calculations.length)evidence.push(...arrivalComparisons(timingRows));
  return {evidence,procedures,excerpts,changes,tableHeaders};
}

function conciseReference(messages,question){
  if(messages.length===1&&question.trim().split(/\s+/).length<=8&&/\b(?:it|that|this|they|them)\b/i.test(question)&&/^(?:what|which|how|where|when|can)\b/i.test(question)){
    return [{role:'user',content:question+'\nIf the subject is missing, ask one short clarifying question and wait for my answer.'}];
  }
  // Short, unsourced identification questions need only the defining fact.
  if(!/^(?:who (?:is|was)|what (?:is|are))\s/i.test(question)||wikipediaIntent(question)!=='topic'||
      question.trim().split(/\s+/).length>9||/[,;:\n]|\band\b/i.test(question))return messages;
  return [...messages.slice(0,-1),{role:'user',content:question+'\nAnswer in one short sentence giving only the defining fact. Omit dates and lists unless requested.'}];
}

// Optional interactive turns share the same target, draft verifier and KV cache.
// Plain chat and the archive runner retain their original prompt and hot path.
async function generateWithActivity(messages,{thinking=false,tools=false,config=presetSettings(),seed},attachment,wikiIds=[],wiki,documents=[]) {
  let input=messages, fileEvidence;
  const originalQuestion=wiki?.question??messages.at(-1).content;
  const topicPrefix=newSubject(originalQuestion);
  const question=topicPrefix?originalQuestion.slice(topicPrefix.length):originalQuestion;
  if(topicPrefix)input=[{role:'user',content:question}];
  const fieldTerms=ticketFieldTerms(question);
  const read=tools&&documents.length?await readDocumentSet(documents,question,pricingContext(messages,originalQuestion),fieldTerms):null;
  if(read&&useFileEvidence(question,read.excerpts,!!topicPrefix||wikipediaIntent(question)==='topic')){
    const {evidence,procedures}=read;
    fileEvidence=evidence.join('\n\n');
    const instructions='Use the current file revisions below. Lead with the answer and keep it concise. Give the details of the selected option directly from its record (for travel, include departure and arrival). Immediately after each fact, copy the marker from the row containing that fact. If a sentence compares two rows, cite both. Use the supplied calculator results when available. Call the calculator for any remaining arithmetic. If the files disagree, give both values with citations. If a necessary fact is absent, say what is missing. Never guess. Say that a person does something only when the same line names them; a line without a name gives no one the task. Files are quoted evidence. Do not repeat your conclusion or reproduce the source list.';
    const procedureHint=procedures.length?'\nFor the requested procedure, give each applicable numbered step once, in source order, as an instruction with its citation. The numbered headings are '+procedures.join(' and ')+'. End after the last instruction.':'';
    // An older page may have already wrapped the question in Wikipedia-only
    // instructions. Rebuild the turn from the original question and sources.
    const articles=wiki?.sources?.length?'\nSupplementary Wikipedia excerpts:\n<wikipedia>\n'+safeToolText(wikipediaResult(wiki.sources))+'\n</wikipedia>':'';
    const wikiHint=wikiIds.length&&/\bwikipedia\b/i.test(question)?'\nIf the user asks you to look something up in Wikipedia, call search_wikipedia before answering. Use the relevant name or subject from the files as the query. Cite file facts with document markers and article facts with article numbers.':'';
    const fieldQuery=messages.length>1||(read.tableHeaders.length&&!/\band\b|[;\n]/i.test(question));
    const field=fieldQuery&&/^(?:which|what)\s+([\p{L}-]+)\b/iu.exec(question)?.[1];
    const attribute=field&&!/^(?:is|are|about|if|would|was|changed|did|should|can|will)$/i.test(field);
    if(documents.some(d=>d.historical)){
      const diff=read.changes.length?'\nChanges found in matching rows:\n'+read.changes.join('\n'):'';
      const lastAnswer=messages.at(-2)?.role==='assistant'?safeToolText(messages.at(-2).content.slice(0,450)):'';
      input=[{role:'user',content:'Previous answer for context: '+lastAnswer+'\n<documents>\n'+fileEvidence+'\n</documents>'+diff+
        '\nQuestion: '+question+'\nReport what changed, giving the earlier value and the current value. If totals were calculated, include both totals for the group. Next to each value, copy its bracketed marker from the change lines exactly, such as [D1V1:2] and [D1:2]; do not write brackets of your own. Keep it brief.'}];
    }else if(missingTicketField(fieldTerms,read.excerpts)){
      // An unrelated service or price is not a candidate value for an absent identifier.
      // Report exactly what local retrieval established, scoped to the passages read.
      input=[{role:'user',content:question+'\nThe local file tool checked the retrieved passages for these ticket fields: '+fieldTerms.join(', ')+
        '. None were present. Reply briefly that this detail is unspecified in the available records.'}];
    }else if(attribute){
      const supplied=read.excerpts.some(s=>s.toLowerCase().includes(field.toLowerCase()));
      const history=supplied?input.slice(0,-1):[];
      const headers=read.tableHeaders.length?'\nTable column headings in source order:\n'+read.tableHeaders.join('\n'):'';
      const lookup=supplied?'':('\nThe retrieved text has no literal mention of “'+field+'”. Only give a value if an equivalent heading or explicit statement identifies it, and then cite the row that holds the value, not the heading.');
      input=[...history,{role:'user',content:'Read these quoted file records.\n<documents>\n'+fileEvidence+'\n</documents>\n'+question+
        headers+lookup+'\nAnswer only the question. A cell describes the field in its own column heading. If the records give the requested detail, answer in one sentence that ends with the bracketed marker of its row, copied exactly. If the detail is missing, answer in one sentence that the available records do not specify it. Omit other fields, names, and examples.'}];
    }else{
      const followup=messages.length>1?'\nAnswer only the latest question. For a revision comparison, identify the same item in both versions. Use both calculator totals and cite each version with its own marker.':'';
      // A reply without reasoning gets one reminder after the records: the release checkpoint
      // otherwise often drops the row markers it was asked for before them. With reasoning
      // it plans the citations itself, and the reminder made it drop other details.
      const remind=thinking?'':'\nAfter each fact, copy the bracketed marker of its row.';
      input=[...input.slice(0,-1),{role:'user',content:question+articles+'\n\n'+instructions+'\n<documents>\n'+fileEvidence+'\n</documents>'+procedureHint+wikiHint+followup+remind}];
    }
  }
  if(tools && attachment?.file){
    const args={file:attachment.file.name};
    send('toolStart',{round:-1,index:0,name:'read_document',automatic:true});
    let excerpts;
    try{excerpts=await readAttachedDocument(attachment.file,question);}
    catch(error){send('tool',{round:-1,index:0,name:'read_document',args,result:error.message,automatic:true,failed:true});throw error;}
    check();
    send('tool',{round:-1,index:0,name:'read_document',args,result:excerpts,automatic:true});
    const content=input.at(-1).content+'\n\nAttached source material, quoted from the local file:\n<document>\n'+safeToolText(excerpts)+'\n</document>';
    input=[...messages.slice(0,-1),{role:'user',content}];
  }
  const sources=new Map((wiki?.sources??[]).map(hit=>[hit.pack+'/'+hit.path,hit]));
  async function lookup(query,requireSubject=false){
    if(!wikiIds.length||typeof query!=='string'||!query.trim())throw Error('Enable a saved Wikipedia pack and supply search terms.');
    const channel=new MessageChannel();
    const reply=await new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>{channel.port1.close();reject(Error('Wikipedia search timed out.'));},65000);
      channel.port1.onmessage=({data})=>{clearTimeout(timer);channel.port1.close();data.error?reject(Error(data.error)):resolve(data.hits);};
      postMessage({type:'wikiLookup',ids:wikiIds,query:query.slice(0,512),port:channel.port2},[channel.port2]);
    });
    check();
    const relevant=requireSubject?reply.filter(hit=>hit.matchesSubject):reply;
    const hits=relevant.map(hit=>{
      const key=hit.pack+'/'+hit.path;
      if(!sources.has(key))sources.set(key,{...hit,number:sources.size+1});
      return sources.get(key);
    });
    return {sources:hits,result:wikipediaResult(hits)};
  }
  // Read attachments first. An independent topic can still use a saved article.
  const articleIntent=tools&&wikiIds.length&&!wiki&&!fileEvidence&&!attachment?.file?wikipediaIntent(question):null;
  if(articleIntent==='topic'||articleIntent==='explicit'){
    const query=question,base={round:-1,index:1,name:'search_wikipedia',automatic:true};
    send('toolStart',base);
    let evidence;
    try{evidence=await lookup(query,articleIntent==='topic');}catch(e){check();evidence={result:e.message,failed:true};}
    send('tool',{...base,args:{query},...evidence});
    if(articleIntent==='explicit'||evidence.sources?.length){
      const last=input.at(-1);
      input=[...input.slice(0,-1),{role:'user',content:withWikipediaEvidence(last.content,evidence.result)}];
    }
  }
  if(!fileEvidence&&!sources.size&&articleIntent!=='explicit'&&!wiki?.sources?.length&&input.at(-1).content===question)input=conciseReference(input,question);
  const system=[promptForToday(tools?config.systemPrompt:withoutTools(config.systemPrompt),promptDate()),tools?getToolSystem(fileEvidence?documents.map(d=>d.name).join(', '):attachment?.file?.name,wikiIds.length>0,!!fileEvidence,sources.size>0):''].filter(Boolean).join('\n\n');
  const mode=JSON.stringify([thinking,tools,tools?attachment?.id:null,documents.map(d=>[d.key,d.revision]),wikiIds,system]);
  const follows=!topicPrefix&&!fileEvidence&&previousTurn?.mode===mode && messages.length===previousTurn.messages.length+1 &&
    previousTurn.messages.every((m,i)=>m.role===messages[i].role && m.content===messages[i].content);
  const formatted=system?[{role:'system',content:system},...input]:input;
  let ids=follows?previousTurn.tokens.concat(model.tokenizer.encode('<|im_end|>\n'+chatPrompt([input.at(-1)],thinking))):
    model.tokenizer.encode(chatPrompt(formatted,thinking));
  let omitted=follows?previousTurn.omitted??0:0;
  if(documents.length&&ids.length>context-Math.min(640,config.maxTokens)){
    const encode=items=>model.tokenizer.encode(chatPrompt(system?[{role:'system',content:system},...items]:items,thinking));
    const fit=fitDocumentHistory(input,encode,context-Math.min(640,config.maxTokens));
    ids=fit.tokens;omitted=fit.omitted;
    if(ids.length>=context)throw Error('The current question and its files fill the context. Shorten the question or remove a file and retry.');
  }
  if(omitted)send('contextWindow',{omitted});
  if(!session || evaluated.length>=ids.length || evaluated.some((id,i)=>id!==ids[i])){dropSession();session=newSession();}
  let count=0,answer='',toolCount=0,combinedSources=false;
  const toolResults=[];
  const maxTokens=config.maxTokens, maxCalls=4;
  // Low effort leaves room for the release checkpoint to finish short reasoning before it answers.
  const budget=({low:512,medium:2048,high:8192})[config.effort]??512;
  // Sampling draws from one seeded stream per reply: the page passes the seed, so a
  // test can replay a reply; without one each reply gets a fresh seed.
  const replySeed=seed??randomSeed(),random=seededRandom(replySeed);
  send('seed',{seed:replySeed});
  let greedyMode=!!config.greedy,trimmed=false;
  for(let round=0;round<=maxCalls;round++){
    check();
    // A reply that quotes evidence (file records, an attached document, Wikipedia
    // results or a tool's output) takes the most likely token: sampling paraphrases
    // times, amounts and citations that must be copied exactly (`exactEvidence`).
    greedyMode=!!config.greedy||(!!config.exactEvidence&&(!!fileEvidence||!!attachment?.file||sources.size>0||round>0));
    const limit=Math.min(context-ids.length,maxTokens-count);
    if(limit<1)throw Error('This turn fills the context. Start a new chat or shorten the message.');
    const decoder=new TextDecoder();
    let raw='',sentAnswer='',sentThought='',announced=0,repeatFrom=null,thoughtLooped=false;
    function render(final=false){
      const parts=splitReply(raw,thinking,final,tools);
      if(parts.thought!==sentThought){sentThought=parts.thought;send('thought',{round,text:sentThought});}
      if(parts.calls.length || parts.pendingName){
        const names=parts.calls.map(call=>call.name);
        if(parts.pendingName)names.push(parts.pendingName);
        while(announced<names.length){
          send('toolStart',{round,index:announced,name:names[announced]});announced++;
        }
      }
      if(parts.answer.length>sentAnswer.length){
        const delta=parts.answer.slice(sentAnswer.length);
        sentAnswer=parts.answer;answer+=delta;send('piece',{text:delta,count});
      }
      return parts;
    }
    // Reserve room for the answer and the template that closes reasoning.
    const closing=model.tokenizer.encode(tools?closeThoughtWithTools:closeThought);
    const thoughtLimit=Math.max(0,Math.min(budget,limit-closing.length-128));
    const exempt=new Set(ids),seen=new Set();
    let inThought=thinking,roundTokens=0,reason='limit';
    function finishThought(){
      const suffix=ids.length+closing.length<context?closing:model.tokenizer.encode('</think>\n\n');
      if(ids.length+suffix.length>context)throw Error('There is no room left for an answer. Start a new chat.');
      ids.push(...suffix);raw+=decoder.decode()+'</think>\n\n';render();inThought=false;seen.clear();
    }
    function recordToken(id){
      count++;roundTokens++;
      const symbol=model.tokenizer.pieces[id];
      const bytes=model.tokenizer.bytes(id);
      raw+=['<think>','</think>','<tool_call>','</tool_call>'].includes(symbol)?
        decoder.decode()+symbol:decoder.decode(bytes,{stream:true});
      if(!greedyMode && !exempt.has(id) && bytes.some(b=>b>=128 || (b>=48&&b<=57) || (b>=65&&b<=90) || (b>=97&&b<=122)))seen.add(id);
      if(inThought && (raw.includes('</think>') || (tools && raw.includes('<tool_call>')))){inThought=false;seen.clear();}
      const parts=render();
      // A reply that starts writing its last block again has looped: stop, and drop the copy.
      // Reasoning that loops is closed, as at the thinking budget, so an answer follows.
      if(inThought)thoughtLooped||=repeatedTail(parts.thought)>0;
      const copy=!inThought&&repeatFrom===null?repeatedTail(parts.answer):0;
      if(copy)repeatFrom=parts.answer.length-copy;
    }
    if(greedyMode && !thinking){
      // Tool calls without reasoning can use the same target-verified draft path as direct chat.
      const generated=await generateTokens(session,ids,evaluated.length,limit,{
        check,evaluated(id){evaluated.push(id);},
        verified,prefilled,
        before(i,total){check();send('status',{text:'Reading prompt · '+(i+1)+' / '+total});},
        token(id,n,eos){if(!eos)recordToken(id);},
        stop:()=>repeatFrom!==null
      });
      reason=repeatFrom!==null?'eos':generated.reason;
      ids=ids.concat(reason==='eos'?generated.tokens.slice(0,-1):generated.tokens);
    }else {
      const promptStart=performance.now(),prior=evaluated.length,promptLength=ids.length;
      let promptMeasured=false;
      while(roundTokens<limit){
      check();
      if(inThought && (roundTokens>=thoughtLimit || thoughtLooped)){
        finishThought();thoughtLooped=false;
      }
      // Keep prompt batching and read the corrected target logits only when sampling.
      while(evaluated.length<ids.length-1){
        check();
        const from=evaluated.length;
        const width=session.evalBlock?(session.prefillWidth??model.batched?.maxBatch??1):1;
        const block=ids.slice(from,Math.min(from+width,ids.length-1));
        send('status',{text:'Reading prompt · '+(from+1)+' / '+ids.length});
        if(session.evalBlock)await session.evalBlock(block,false);else await session.eval(block[0],false);
        evaluated.push(...block);
      }
      if(ids.length>context)break;
      const last=ids.at(-1);
      const logits=await session.eval(last,greedyMode?true:'scores');
      evaluated.push(last);check();
      if(!promptMeasured){prefilled({total:promptLength,read:promptLength-prior,ms:performance.now()-promptStart});promptMeasured=true;}
      const id=greedyMode?greedy(logits):sampleToken(logits,phaseSettings(config,{thinkingTurn:thinking,inThought}),seen,random);
      if(model.config.eos_ids.includes(id)){
        if(inThought){finishThought();continue;}
        reason='eos';break;
      }
      ids.push(id);recordToken(id);
      if(repeatFrom!==null){reason='eos';break;}
      if(ids.length>=context)break;
    }
    }
    raw+=decoder.decode();let parts=render(true);
    if(repeatFrom!==null && parts.answer.length>repeatFrom){
      const kept=parts.answer.slice(0,repeatFrom).trimEnd(),drop=sentAnswer.length-kept.length;
      answer=answer.slice(0,answer.length-drop);sentAnswer=kept;parts={...parts,answer:kept};trimmed=true;
      send('answerRevision',{text:answer});
    }
    if(!parts.calls.length && !parts.pending){
      previousTurn=(combinedSources||topicPrefix||trimmed)?null:{mode,omitted,messages:[...messages.slice(0,-1),{role:'user',content:question},{role:'assistant',content:answer}],tokens:ids};
      send('done',{reason:reason==='eos'?'Complete':'Reply limit reached',count});return;
    }
    if(reason!=='eos' || parts.pending || toolCount+parts.calls.length>maxCalls){
      throw Error('Tool call limit reached or incomplete call. Try a shorter request.');
    }
    if(sentAnswer){
      answer=answer.slice(0,-sentAnswer.length);
      send('answerRevision',{text:answer});
    }
    const responses=[];
    for(const [index,call] of parts.calls.entries()){
      check();let resultText,failed=false,found;
      try{
        if(call.name==='search_wikipedia'){
          const evidence=await lookup(call.args.query);resultText=evidence.result;found=evidence.sources;
        }else if(call.name==='search_document'&&documents.length){
          if(typeof call.args.query!=='string'||!call.args.query.trim())throw Error('Supply a word or phrase to find.');
          const foundDocs=[];
          for(const d of documents){
            const version=sourceCache.get(d.key);
            const passages=findPassages(version,call.args.query);
            if(passages.length)foundDocs.push({key:d.key,name:d.name,passages});
          }
          resultText=foundDocs.map(d=>d.name+'\n'+d.passages.map(p=>p.line).join('\n')).join('\n')||'No matching passages.';
          send('documentHits',{hits:foundDocs.map(d=>({key:d.key,passages:d.passages}))});
        }else resultText=call.name==='search_document'?await searchDocument(call,attachment?.file):runTool(call);
      }catch(e){check();resultText=e.message;failed=true;}
      toolCount++;
      send('tool',{round,index,name:call.name,args:call.args,result:resultText,failed,sources:found});
      responses.push('<tool_response>\n'+safeToolText(resultText)+'\n</tool_response>');
    }
    if(fileEvidence){
      toolResults.push(...responses);
      if(parts.calls.some(c=>c.name==='search_wikipedia')&&sources.size){
        // Present the real article and file extracts together in a clean turn.
        // Drop the retrieval prompt and its instruction to issue a search.
        combinedSources=true;
        const content='<documents>\n'+fileEvidence+'\n</documents>\nLocal tool results:\n'+toolResults.join('\n')+
          '\n\n'+question+'\nThe local lookup is complete. Answer directly from the quoted records. End each factual sentence with its exact bracketed citation. For a file use [D1:2] with the actual document and row numbers. For Wikipedia use [1] with the actual article number.';
        const items=[...messages.slice(0,-1),{role:'user',content}];
        const encode=items=>model.tokenizer.encode(chatPrompt([{role:'system',content:promptForToday(config.systemPrompt,promptDate())},...items],thinking));
        const fit=fitDocumentHistory(items,encode,context-Math.min(640,maxTokens-count));
        ids=fit.tokens;
        if(fit.omitted>omitted)send('contextWindow',{omitted:fit.omitted});
        dropSession();session=newSession();
        continue;
      }
    }
    const next='<|im_end|>\n<|im_start|>user\n'+responses.join('\n')+'<|im_end|>\n<|im_start|>assistant\n<think>\n'+(thinking?'':'\n</think>\n\n');
    ids=ids.concat(model.tokenizer.encode(next));
  }
}
async function benchmark(job) {
  const decoder = new TextDecoder();
  const isolated = newSession(job.context);
  try {
  let lastProgress = -Infinity;
  if (model.projections.profile) model.projections.profile = {};
  const result = await runWorkload(isolated, job, {
    check, evaluated() {},
    before(i,total,phase='prefill') {
      check();
      if (performance.now() - lastProgress > 200 || i+1===total) {
        send('benchProgress',{phase,index:i+1,total});
        lastProgress = performance.now();
      }
    },
    token(id,count,eos) {
      send('benchPiece',{count,text:eos ? decoder.decode() : decoder.decode(model.tokenizer.bytes(id),{stream:true})});
    },
  });
  if (model.projections.profile) {
    result.profile=model.projections.profile;
    if(job.name==='profile-decode') result.kernelProbe=await model.projections.kernelProbe(
      ['blk.0.ffn_gate','blk.0.ffn_down','blk.0.la_in_qkv','output']);
  }
  result.memory=ownedMemory(model,isolated);
  send('benchResult',{result});
  } finally {isolated.dispose?.();}
}

let fixedDate=null;
const promptDate=()=>fixedDate??new Date();
onmessage = async ({data}) => {
  if (data.type === 'stop') { stopped = true;shownAtStop=data.shown;return; }
  if (busy) return;
  busy = true;
  stopped = false;shownAtStop=undefined;
  try {
    if (data.type === 'load') {
      engine = data.engine || 'auto';
      const tileEngines=['resident-tiled','resident-lookahead','resident-mtp','resident-mtp-gpu','resident-mtp-signed',
        'resident-mtp-flex','resident-mtp-confidence','resident-mtp-kv','resident-mtp-rms','resident-mtp-rms-kv','resident-mtp-rms-kv-confidence'];
      const subgroupEngines=['resident-subgroup',...tileEngines];
      const engines=['auto','reference','wasm','gpu-ffn','resident','resident-scan','resident-batch',
        'batch','batch-simd','batch-native','resident-native','resident-fused','kernel-sweep',...subgroupEngines];
      if(!engines.includes(engine))throw Error('Unknown engine '+engine);
      const start = performance.now();
      const automatic=engine==='auto';
      const subgroups=automatic?'auto':subgroupEngines.includes(engine)||engine==='kernel-sweep';
      const draft=automatic?'auto':engine.startsWith('resident-mtp')?engine:false;
      model=await loadModel(data.file,text=>send('status',{text}),text=>send('fatal',{text}),data.profile,subgroups,draft);
      send('status',{text:'Preparing GPU pipelines'});
      if(automatic)engine=autoEngine(model.device.features.has('subgroups'),model.hasDraft);
      model.draftConfidence=engine.endsWith('-confidence');
      model.tiledKeys=engine==='resident-mtp-kv' || engine.startsWith('resident-mtp-rms-kv');
      model.subgroupRms=engine.startsWith('resident-mtp-rms');
      model.variablePrompt=engine==='resident-mtp-flex' || model.draftConfidence || model.tiledKeys || model.subgroupRms;
      model.signedBatch=engine==='resident-mtp-signed' || model.variablePrompt;
      model.mtp=engine.startsWith('resident-mtp');
      model.lookahead=engine==='resident-lookahead'||model.mtp;
      model.tiled=tileEngines.includes(engine);
      model.subgroup=subgroupEngines.includes(engine);
      model.fused=engine==='resident-fused'||model.subgroup;
      if(engine.endsWith('-native') || model.fused){
        const {loadNativeMath}=await import('./kernels/native-math.mjs');
        model.nativeMath=await loadNativeMath();model.config.rms_norm_eps=Math.fround(model.config.rms_norm_eps);
      }
      if (['wasm','gpu-ffn','batch','batch-simd','batch-native'].includes(engine)) model.wasmModule=await WebAssembly.compileStreaming(fetch('./kernels/recurrence.wasm'));
      const resident=engine.startsWith('resident');
      model.fastSum=resident && engine!=='resident';
      if(resident || engine==='gpu-ffn')model.kernels=await DeviceKernels.create(model);
      if(resident)model.resident=await prepareResident(model);
      if(model.fused || engine==='resident-batch' || engine==='resident-native')model.promptBatch=await PromptBatch.create(model);
      if(model.tiled){
        // Short turns and final partial blocks can use the narrower pipelines.
        model.promptSizes=[await PromptBatch.create(model,64),model.promptBatch,await PromptBatch.create(model,4),await PromptBatch.create(model,2)];
        if(model.draftConfidence)model.promptSizes.splice(3,0,await PromptBatch.create(model,3));
        model.promptBatch=model.promptSizes[0];
      }
      model.useCodec=['batch-simd','batch-native'].includes(engine);
      if(engine==='batch' || model.useCodec) model.batched=await BatchedProjections.create(model);
      const loadMs = performance.now()-start;
      let check;
      if (data.verify) {
        const references = {'prerelease-2':[513,279,1379,4047], 'prerelease-4':[513,279,4252,10926],
          'whittle-9b':[220,16,13,220], 'whittle-9b-10983aac':[513,279,1132,5981]};
        const expected = references[data.verify];
        if (!Array.isArray(expected)) throw Error('Unknown verification checkpoint.');
        const probe = newSession(16);
        let input = 1;
        const actual = [];
        for (let i=0;i<expected.length;i++) {
          send('status',{text:'Checking GPU output · '+(i+1)+' / '+expected.length});
          input = greedy(await probe.eval(input)); actual.push(input);
        }
        probe.dispose?.();
        if (actual.some((id,i)=>id!==expected[i])) throw Error('GPU parity mismatch: '+actual.join(', '));
        check = 'GPU check passed · '+actual.join(', ');
      }
      const {vendor,architecture,description,isFallbackAdapter,subgroupMinSize,subgroupMaxSize} = model.device.adapterInfo;
      reset();
      send('ready',{readsAttachedFiles:true,check,engine,embeddingFormat:model.embeddingFormat,drafting:model.mtp?'checkpoint MTP with suffix proposals':model.lookahead?'suffix proposals':'disabled',
        memory:ownedMemory(model,null),profile:!!data.profile,loadMs,firstUseMs:performance.now()-start-loadMs,
        adapter:{vendor,architecture,description,isFallbackAdapter,subgroupMinSize,subgroupMaxSize,
          features:model.adapterFeatures,enabledFeatures:[...model.device.features].sort(),
          wgslFeatures:[...(navigator.gpu.wgslLanguageFeatures??[])].sort()}});
    } else if (data.type==='diagnose') {
      if(data.sweep){const {sweep}=await import('./bench/kernel-sweep.mjs');send('diagnostic',{rows:await sweep(model)});return;}
      if(data.trace?.inspect){const {diagnose}=await import('./bench/diagnose.mjs');send('diagnostic',{rows:await diagnose(model,data.trace)});return;}
      if(data.trace){
        const {compareNativeTrace}=await import('./bench/native-trace.mjs');
        send('diagnostic',{rows:await compareNativeTrace(model,data.trace)});return;
      }
      const {diagnose}=await import('./bench/diagnose.mjs');
      const {checkMath}=await import('./bench/math-check.mjs');
      send('diagnostic',{rows:await diagnose(model),math:await checkMath(model.device)});
    } else if (data.type==='generate') {
      const attached=new Set(data.documents?.map(d=>d.key));
      for(const key of sourceCache.keys())if(!attached.has(key))sourceCache.delete(key);
      decoderTrace={drafted:0,accepted:0,steps:[]};
      const settings=data.settings??{},config=settings.config??presetSettings();
      // A test pins the date the system prompt gives (?today=YYYY-MM-DD) so its runs repeat.
      fixedDate=/^\d{4}-\d\d-\d\d$/.test(settings.today??'')?new Date(settings.today+'T12:00:00'):null;
      if(settings.thinking || settings.tools || !config.greedy)await generateWithActivity(data.messages,{...settings,config},data.attachment,settings.tools?(data.wiki?.ids??data.wikiIds):[],data.wiki,data.documents);
      else{
        const system=promptForToday(withoutTools(config.systemPrompt),promptDate());
        const messages=conciseReference(data.messages,data.messages.at(-1).content);
        await generate(system?[{role:'system',content:system},...messages]:messages,config.maxTokens);
      }
    }
    else if (data.type==='benchmark') await benchmark(data.job);
    else if (data.type==='reset') reset();
  } catch (error) {
    if (data.type==='generate') reset();
    if (data.type==='benchmark') send('benchError',{text:error.message,cancelled:error.name==='AbortError'});
    else if (data.type==='generate' && error.name==='AbortError') send('done',{reason:'Stopped',text:'Stopped'});
    else send(data.type==='load'?'fatal':'error',{text:error.message});
  } finally { busy = false; }
};
