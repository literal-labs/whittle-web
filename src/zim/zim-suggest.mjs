// Title suggestions and title search from a ZIM archive's title-ordered listing. Not ported: the
// Rust crate exposes the listing but no search. The archive's Xapian indexes have no permissively
// licensed reader; full-text search uses our own index instead (zim-fulltext.mjs).
//
// suggest(): prefix match, case- and accent-insensitive
// 1. Normalise the query: collapse whitespace and underscores. Fold = NFKD, drop combining marks,
//    lower-case. A title matches when its fold starts with the query's fold.
// 2. The listing is sorted by title bytes, so case and accents are not adjacent in it. Binary
//    search for each case variant of the query (as typed, lower, first letter upper and Title
//    Case of both, upper, and the same with accents removed) and scan forward while titles share
//    that exact prefix, at most scanLimit titles per variant. Also scan the run sharing all but
//    the last word, so a last word in unusual case ("World War II") is still found.
// 3. Try single-letter accent substitutions (o→ö, e→é, ...) at each position whose prefix still
//    exists in the listing, so "schrodinger" reaches "Schrödinger". Titles with two or more
//    accents the query lacks can be missed.
// 4. Rank: exact folded title, then whole-word prefix, then any prefix; content entries before
//    redirects; shorter titles first; then listing order. Redirects that resolve to an entry
//    already listed are dropped.
//
// searchTitles(): the fallback until a pack's full-text index exists (fullText:false in the worker)
// Collect the titles that start with the query's first k words, for k = all words down to 1,
// and keep those whose words cover every query word (stop words optional) as word prefixes.
// Stop at the first k that yields a full match. "harry potter chamber secrets" backs off to the
// "Harry Potter" run and finds "Harry Potter and the Chamber of Secrets". Titles that do not
// start with a query word are never found; the full-text index (zim-fulltext.mjs) finds those.
import {compareBytes,encodeUtf8} from './zim-reader.mjs';

const fold=text=>text.normalize('NFKD').replace(/\p{M}+/gu,'').toLowerCase();
const stripAccents=text=>text.normalize('NFKD').replace(/\p{M}+/gu,'').normalize('NFC');
const words=text=>fold(text).match(/[\p{L}\p{N}]+/gu)??[];
const upperFirst=text=>text.charAt(0).toUpperCase()+text.slice(1);
const titleCase=text=>text.replace(/(^|[\s\-(])(\p{L})/gu,(_,a,b)=>a+b.toUpperCase());
const startsWith=(bytes,prefix)=>bytes.length>=prefix.length&&prefix.every((b,i)=>bytes[i]===b);
const STOP=new Set('a an and the of in on to for at by with from or as is'.split(' '));

// Accented Latin letters by base letter, derived from Unicode decomposition.
let accented;
function accentForms(letter){
  if(!accented){
    accented=new Map();
    for(let cp=0xc0;cp<0x250;cp++){
      const ch=String.fromCodePoint(cp),base=stripAccents(ch);
      if(base!==ch&&/^[A-Za-z]$/.test(base))(accented.get(base)??accented.set(base,[]).get(base)).push(ch);
    }
  }
  return accented.get(letter)??[];
}

// The archive's title index: the article listing (6.1+), else every entry by title restricted to
// the front namespace.
export async function titleIndex(archive){
  if(archive.titleIndex!==undefined)return archive.titleIndex;
  let listing=await archive.articleListByTitle(),articlesOnly=true;
  if(!listing){listing=await archive.entryListByTitle();articlesOnly=false;}
  const ns=archive.newNamespaceScheme?'C':'A';
  return archive.titleIndex=listing?{listing,articlesOnly,namespace:ns}:null;
}

async function titleAt(archive,index,i){
  const entry=await archive.entryAt(await index.listing.get(i));
  entry.titleBytes??=encodeUtf8(entry.title);
  return entry;
}
// First listing position whose (namespace, title) is not before (ns, prefix).
async function lowerBound(archive,index,prefix){
  let low=0,high=index.listing.length;
  const ns=index.namespace.charCodeAt(0);
  while(low<high){
    const mid=low+((high-low)>>>1),e=await titleAt(archive,index,mid),b=e.namespace.charCodeAt(0);
    if(index.articlesOnly?compareBytes(e.titleBytes,prefix)<0:b<ns||b===ns&&compareBytes(e.titleBytes,prefix)<0)low=mid+1;else high=mid;
  }
  return low;
}

// Front-article entries whose folded title starts with the folded query (steps 1-3 above).
async function collect(archive,index,query,{scanLimit,accents=true}){
  const want=fold(query),found=new Map();
  const front=e=>(index.articlesOnly||e.namespace===index.namespace)&&(e.kind==='redirect'||e.kind==='content'&&/^text\/html/.test(e.mimetype));
  async function scan(variant){
    const prefix=encodeUtf8(variant);
    for(let i=await lowerBound(archive,index,prefix),n=0;i<index.listing.length&&n<scanLimit;i++,n++){
      const e=await titleAt(archive,index,i);
      if(!startsWith(e.titleBytes,prefix)||!index.articlesOnly&&e.namespace!==index.namespace)break;
      if(front(e)&&fold(e.title).startsWith(want)&&!found.has(e.index))found.set(e.index,{entry:e,position:i});
    }
  }
  const cases=s=>{const l=s.toLowerCase();return [s,upperFirst(s),titleCase(s),l,upperFirst(l),titleCase(l),s.toUpperCase()];};
  const plain=stripAccents(query),lower=plain.toLowerCase();
  for(const v of new Set([...cases(query),...cases(plain)]))await scan(v);
  // The last word may mix case in ways no variant guesses ("World War II", "iPhone"): also
  // scan the run of titles sharing every word but the last, filtered by the folded query.
  const head=plain.slice(0,plain.lastIndexOf(' ')+1);
  if(head)for(const v of new Set(cases(head)))await scan(v);
  // Accented titles sort after their unaccented neighbours, so try them even when the plain
  // scan already found some: "Schrödinger equation" should outrank a "Schrodinger" redirect.
  if(accents)for(const v of new Set([upperFirst(lower),titleCase(lower)])){
    const chars=[...v];
    for(let i=0;i<chars.length;i++){
      // Stop once no title starts with the unaccented prefix: no longer prefix can match.
      if(i){
        const prefix=encodeUtf8(chars.slice(0,i).join('')),at=await lowerBound(archive,index,prefix);
        if(at>=index.listing.length||!startsWith((await titleAt(archive,index,at)).titleBytes,prefix))break;
      }
      for(const form of accentForms(chars[i]))await scan([...chars.slice(0,i),form,...chars.slice(i+1)].join(''));
    }
  }
  return found;
}

// Sorts candidates and drops redirects whose target is already listed.
async function finish(archive,candidates,numResults,compare){
  const seen=new Set(),out=[];
  for(const c of candidates.sort((a,b)=>compare(a,b)||(a.entry.kind==='redirect')-(b.entry.kind==='redirect')||
    a.entry.title.length-b.entry.title.length||a.position-b.position)){
    const target=c.entry.kind==='redirect'?(await archive.resolve(c.entry).catch(()=>null))?.index:c.entry.index;
    if(target===undefined||seen.has(target))continue;
    seen.add(target);out.push({title:c.entry.title,path:archive.pathOf(c.entry)});
    if(out.length>=numResults)break;
  }
  return out;
}

const cleanQuery=text=>String(text??'').replace(/[\s_]+/gu,' ').trim();

export async function suggest(archive,text,numResults=10,{scanLimit=Math.max(64,numResults*8)}={}){
  const index=await titleIndex(archive),query=cleanQuery(text);
  if(!index||!query||numResults<=0)return [];
  const want=fold(query),found=await collect(archive,index,query,{scanLimit});
  const tier=title=>{const f=fold(title);return f===want?0:/^[^\p{L}\p{N}]/u.test(f.slice(want.length))?1:2;};
  return finish(archive,[...found.values()].map(c=>({...c,tier:tier(c.entry.title)})),numResults,(a,b)=>a.tier-b.tier);
}

export async function searchTitles(archive,text,numResults=10,{runLimit=1000}={}){
  const index=await titleIndex(archive),terms=words(cleanQuery(text));
  if(!index||!terms.length||numResults<=0)return [];
  const required=terms.filter(w=>!STOP.has(w)),need=required.length?required:terms;
  const scored=new Map();
  for(let k=terms.length;k>=1;k--){
    // Accent substitution only for the whole query: the backed-off prefixes are for coverage.
    const found=await collect(archive,index,terms.slice(0,k).join(' '),{scanLimit:runLimit,accents:k===terms.length});
    for(const c of found.values()){
      if(scored.has(c.entry.index))continue;
      const title=words(c.entry.title);
      const hits=need.filter(w=>title.some(t=>t.startsWith(w))).length;
      scored.set(c.entry.index,{...c,hits,exact:title.join(' ')===terms.join(' '),extra:title.filter(t=>!STOP.has(t)).length-hits});
    }
    if([...scored.values()].some(c=>c.hits===need.length))break;
  }
  return finish(archive,[...scored.values()].filter(c=>c.hits),numResults,(a,b)=>b.exact-a.exact||b.hits-a.hits||a.extra-b.extra);
}
