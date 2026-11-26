// The two immutable Kiwix editions are hosted alongside the app, or at the hosting
// page's knowledgeUrl (host-config.mjs). Only explicit
// installation reads a pack URL. Every subsequent operation takes a local File.
import {savedFile,holdSavedModel} from '../runtime/checkpoint.mjs';
import {hostConfig} from '../runtime/host-config.mjs';
export const packs=[
  {id:'physics',title:'Physics',count:88753,edition:'October 2026',description:'Physics, optics, astronomy and related subjects.',name:'wikipedia_en_physics_mini_2026-10.zim',bytes:53103685,sha256:'b7c409786d17cbaee9fb8d8baa9d7f9210747240d482cd98ba4b518796ff710c'},
  {id:'top',title:'Top articles',count:703608,edition:'September 2026',description:'A general collection spanning history, culture, science and more.',name:'wikipedia_en_top_mini_2026-09.zim',bytes:296858160,sha256:'9e75b5f03b4ff61864772d811bd9715c9cdc27a429229abb779aaa3cc3aa8e05'}
].map(p=>({...p,url:hostConfig.packUrls?.[p.id]??(hostConfig.knowledgeUrl??'./knowledge/')+p.name,directory:'whittle-wikipedia'}));

// The permissive JS reader (src/zim/) is the default. ?zimReader=libzim, or localStorage
// whittle-zim-reader=libzim, selects the GPL openZIM libzim worker for comparison.
export function zimReader(){
  // A hosting page that doesn't serve libzim turns the switch off (host-config.mjs).
  if(hostConfig.libzim===false)return 'js';
  try{if(new URLSearchParams(globalThis.location?.search).get('zimReader')==='libzim')return 'libzim';}catch{}
  try{if(globalThis.localStorage?.getItem('whittle-zim-reader')==='libzim')return 'libzim';}catch{}
  return 'js';
}
function readerWorker(){
  return zimReader()==='libzim'?new Worker(new URL('../../assets/libzim-wasm.js',import.meta.url))
    :new Worker(new URL('../zim/zim-worker.mjs',import.meta.url),{type:'module'});
}

async function withReader(pack,operation,signal){
  signal?.throwIfAborted();
  const release=await holdSavedModel(pack);
  let worker;
  try{
    const file=await savedFile(pack);
    if(!file)throw Error(pack.title+' is no longer saved. Open Offline Wikipedia to install it.');
    signal?.throwIfAborted();
    worker=readerWorker();
    function ask(message){
      signal?.throwIfAborted();
      return new Promise((resolve,reject)=>{
        const channel=new MessageChannel();
        const failed=()=>finish(reject,Error('The local Wikipedia reader could not open this archive.'));
        const abort=()=>finish(reject,signal.reason);
        const timer=setTimeout(failed,30000);
        function finish(fn,value){clearTimeout(timer);signal?.removeEventListener('abort',abort);channel.port1.close();worker.removeEventListener('error',failed);fn(value);}
        signal?.addEventListener('abort',abort,{once:true});worker.addEventListener('error',failed);
        channel.port1.onmessage=({data})=>data?.error?finish(reject,Error(data.error)):finish(resolve,data);
        worker.postMessage(message,[channel.port2]);
      });
    }
    // libzim ignores opfs; the JS reader uses it for synchronous OPFS reads where supported.
    await ask({action:'init',files:[file],opfs:{directory:pack.directory,name:pack.sha256}});
    return await operation(ask);
  }finally{worker?.terminate();release();}
}

const compact=text=>text.replace(/\s+/gu,' ').trim();
function fragment(html){
  // Template contents remain inert. Copy plain text only, never adopt an archive node.
  const t=document.createElement('template');t.innerHTML=html;return t.content;
}
async function readEntry(ask,path){
  const entry=await ask({action:'getEntryByPath',path,follow:true});
  if(!entry.mimetype?.startsWith('text/html')||!entry.content.length)throw Error('This entry has no readable article.');
  const tree=fragment(new TextDecoder().decode(entry.content));
  const source=tree.querySelector('.zim-footer a[href*="en.wikipedia.org/wiki/"]')?.getAttribute('href');
  const original=source?.startsWith('https://en.wikipedia.org/wiki/')?source:'https://en.wikipedia.org/wiki/'+encodeURIComponent(path);
  const content=tree.querySelector('.mw-parser-output')??tree.querySelector('main')??tree;
  for(const node of content.querySelectorAll('script,style,figure,.navbox,.metadata,.mw-editsection,sup.reference,.zim-footer'))node.remove();
  const paragraphs=Array.from(content.querySelectorAll('p,h2,h3,li,tr'),node=>compact(node.textContent)).filter(Boolean);
  const lead=Array.from(content.querySelectorAll('p')).filter(p=>!p.closest('table')).map(p=>compact(p.textContent)).find(t=>t.length>64);
  return {original,paragraphs,lead};
}
export function openWikiArticle(source){
  const pack=packs.find(p=>p.id===source.pack);
  if(!pack)throw Error('Unknown Wikipedia edition.');
  return withReader(pack,ask=>readEntry(ask,source.path));
}
const stop=new Set('a an the is are were was i it its this that these those do did does you me my why how which who where when what explain tell about please in on of as with at to and or from for would could should can use search wikipedia offline pack article articles according using give briefly summarize summary answer cite citation citations sources source sentence sentences paragraph paragraphs words two three one'.split(' '));
const referenceQuestion=/^(?:please\s+)?(?:who (?:is|was|were|are)|what (?:is|was|were|are)|tell me about|explain|define|(?:tell me |give me )?(?:the |a )?(?:plot|synopsis|summary) of)\s+(.+?)[?.!]*$/i;

// Unambiguous reference questions can retrieve evidence before generation.
export function wikipediaIntent(text){
  if(/\b(?:without|skip|avoid|(?:do not|don't|don’t|never)\s+(?:use|search|check|consult)(?:\s+on)?)\s+(?:offline\s+)?wikipedia\b/i.test(text))return 'off';
  if(/\b(?:use|search|check|consult|ask)\s+(?:the\s+)?(?:offline\s+)?wikipedia\b|\b(?:on|in|from|according to)\s+(?:offline\s+)?wikipedia\b/i.test(text))return 'explicit';
  const subject=referenceQuestion.exec(text)?.[1];
  if(subject&&!/\b(?:if|my|our|this|these|today|yesterday|tomorrow|multiplied|divided|plus|minus|squared)\b|\d\s*[-+*/×÷^]/i.test(subject))return 'topic';
  return 'chat';
}
export async function searchWiki(ids,question,signal){
  const norm=text=>(text.toLowerCase().match(/[\p{L}\p{N}]+/gu)??[]).filter(w=>!stop.has(w));
  const topic=referenceQuestion.exec(question)?.[1]??question;
  const subject=topic.replace(/^.*?\b(?:plot|synopsis|story|summary)\s+(?:of|for)\s+(?=\S)/iu,'');
  const terms=[...new Set(norm(subject.replace(/\bfibre(s?)\b/gi,'fiber$1')))].slice(0,12);
  if(!terms.length)return [];
  const results=await Promise.all(packs.filter(p=>ids.includes(p.id)).map(pack=>withReader(pack,async ask=>{
    const search=async text=>(await ask({action:'searchWithSnippets',text,numResults:3})).results;
    // Consult both indexes: the subject can name an article exactly even
    // when that article's body has fewer matching words than a related page.
    const key=terms.join(' ');
    let hits=await search(key);
    const suggested=(await ask({action:'suggest',text:key,numResults:8})).suggestions;
    hits.push(...suggested);
    if(!hits.some(r=>norm(r.title).join(' ')===key)&&terms.length>1){
      const phrases=terms.slice(1).map((word,i)=>terms[i]+' '+word);
      for(const phrase of [...new Set(phrases)].slice(-6))hits.push(...await search(phrase));
    }
    const ranked=hits.filter(r=>r.path&&r.title).map((r,i)=>{
      const title=norm(r.title),matches=terms.filter(w=>title.includes(w)).length;
      const exact=title.join(' ')===key;
      return {pack:pack.id,path:r.path,title:r.title,edition:pack.edition,packTitle:pack.title,
        passage:compact(fragment(r.snippet??'').textContent).slice(0,720),
        matchesSubject:matches===terms.length,
        rank:(exact?12:0)+4*matches/terms.length+matches/Math.max(1,title.length)+1/(i+2)};
    }).sort((a,b)=>b.rank-a.rank);
    // An index snippet can end halfway through a qualification. Include
    // the opening paragraph from the same article for the best matches.
    const unique=ranked.filter((hit,i)=>ranked.findIndex(other=>other.path===hit.path)===i).slice(0,3);
    for(const hit of unique){
      const {lead}=await readEntry(ask,hit.path);
      if(lead)hit.passage=lead.length<=1050?lead:lead.slice(0,1049)+'…';
    }
    return unique;
  },signal)));
  const seen=new Set(),passages=new Set(),sources=[];
  const ordered=results.flat().sort((a,b)=>b.rank-a.rank);
  for(const hit of ordered){
    if(ordered[0].rank>=12&&hit.rank<12)break;
    if(seen.has(hit.path)||!hit.passage||passages.has(hit.passage))continue;
    seen.add(hit.path);passages.add(hit.passage);sources.push(hit);
    if(sources.length===3)break;
  }
  return sources;
}
