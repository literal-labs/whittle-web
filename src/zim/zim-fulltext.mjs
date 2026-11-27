// Full-text search over a ZIM archive's articles with our own compact index, built from the
// archive itself (the archives' embedded Xapian databases have no permissively licensed reader
// and no public byte-level format description).
//
// buildFullTextIndex(archive) reads every HTML article once, strips it to text and writes an
// inverted index (one Uint8Array). FullTextIndex.open(source, archive) reads that index lazily
// through the same page cache as the archive, so opening it costs one small read and a query
// reads only the dictionary blocks and posting lists of its terms.
//
// Terms: NFKD fold, combining marks dropped, lower case, runs of letters and digits, then a light
// English plural stemmer. Ranking: BM25 over the article text plus a bonus for terms in the
// title, scaled by the share of query terms matched; the best candidates are then reordered by how
// well their titles match the query. Snippets are cut from the article text around the densest
// cluster of query terms, as plain text.
//
// Index layout (little-endian):
//   header (64 bytes): magic 'WZFT', u16 version, u16 reserved, u32 docCount, u32 termCount,
//     f32 averageLength, u32 blockSize, u32 docsPos, u32 blockIndexPos, u32 blockIndexLength,
//     u32 blocksPos, u32 postingsPos, 16-byte archive UUID, u32 reserved
//   docs: per document u32 archive entry index, u16 length in terms
//   block index: per block u32 block offset, u32 postings offset, varint first-term length, term
//   blocks: per term varint shared-prefix length, varint suffix length, suffix, varint document
//     frequency, varint postings length
//   postings: per document varint document-id delta, varint (min(tf,255) << 1 | in title)
import {PagedStore,ZimError,u16,u32} from './zim-store.mjs';
import {compareBytes,encodeUtf8} from './zim-reader.mjs';

export const INDEX_MAGIC=0x54465a57,INDEX_VERSION=1;
const HEADER_SIZE=64,BLOCK_SIZE=32;
const STOP=new Set('a an and are as at be by for from has have he her his i in is it its of on or she that the their they this to was were which who will with'.split(' '));

// Text -------------------------------------------------------------------------------------------

const ENTITIES={amp:'&',lt:'<',gt:'>',quot:'"',apos:"'",nbsp:' ',ndash:'–',mdash:'—',minus:'−',times:'×',hellip:'…'};
const decodeEntities=text=>text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi,(m,e)=>{
  if(e[0]==='#'){const cp=e[1]==='x'||e[1]==='X'?parseInt(e.slice(2),16):parseInt(e.slice(1),10);return cp>0&&cp<0x110000?String.fromCodePoint(cp):' ';}
  return ENTITIES[e.toLowerCase()]??m;
});
const BLOCK=/<\/?(?:p|div|br|li|ul|ol|dl|dd|dt|tr|td|th|table|caption|h[1-6]|section|figure|figcaption|blockquote|hr)\b[^>]*>/gi;

// Plain text of a Wikipedia article page: the body between the content container and the ZIM
// footer, without styles, scripts or reference markers. Block elements become line breaks.
export function articleText(html){
  let s=html;
  const content=s.indexOf('id="mw-content-text"');
  if(content>=0)s=s.slice(s.indexOf('>',content)+1);
  else{const body=s.search(/<body\b/i);if(body>=0)s=s.slice(body);}
  const footer=s.indexOf('zim-footer');
  if(footer>=0)s=s.slice(0,Math.max(0,s.lastIndexOf('<',footer)));
  s=s.replace(/<(script|style|noscript|template)\b[\s\S]*?<\/\1\s*>/gi,' ')
    .replace(/<sup\b[^>]*\breference\b[^>]*>[\s\S]*?<\/sup>/gi,'')
    .replace(/<!--[\s\S]*?-->/g,'')
    .replace(BLOCK,'\n').replace(/<[^>]*>/g,'');
  return decodeEntities(s).split('\n').map(line=>line.replace(/\s+/gu,' ').trim()).filter(Boolean).join('\n');
}

const fold=text=>text.normalize('NFKD').replace(/\p{M}+/gu,'').toLowerCase();
// Apostrophes inside a word join it ("don't" -> "dont"); a possessive "'s" is dropped.
const WORD=/[\p{L}\p{N}]+(?:['’][\p{L}\p{N}]+)*/gu;

// A light English stemmer: plurals and possessives only, so "particles" meets "particle" without
// conflating words a full suffix stemmer would ("organ" and "organization").
export function stem(word){
  if(word.length<=3||/\d/.test(word))return word;
  if(word.endsWith('ies')&&!/[ae]ies$/.test(word))return word.slice(0,-3)+'y';
  if(word.endsWith('es')&&/(?:ss|sh|ch|x|z)es$/.test(word))return word.slice(0,-2);
  if(word.endsWith('s')&&!/(?:ss|us|is)$/.test(word))return word.slice(0,-1);
  return word;
}
const folded=w=>{w=w.replace(/['’]s$/u,'').replace(/['’]/gu,'');return w.length>48?null:stem(w);};
export const term=word=>folded(fold(word));
// Terms of a text in order. Folding the whole text first is much faster than word by word.
export function terms(text){
  const out=[];
  for(const m of fold(String(text)).matchAll(WORD)){const t=folded(m[0]);if(t)out.push(t);}
  return out;
}

// Encoding --------------------------------------------------------------------------------------

class ByteWriter{
  constructor(size=1024){this.bytes=new Uint8Array(size);this.length=0;}
  reserve(n){
    if(this.length+n<=this.bytes.length)return;
    const next=new Uint8Array(Math.max(this.bytes.length*2,this.length+n));next.set(this.bytes.subarray(0,this.length));this.bytes=next;
  }
  varint(v){this.reserve(5);while(v>=0x80){this.bytes[this.length++]=v&0x7f|0x80;v>>>=7;}this.bytes[this.length++]=v;}
  raw(b){this.reserve(b.length);this.bytes.set(b,this.length);this.length+=b.length;}
  u32(v){this.reserve(4);new DataView(this.bytes.buffer).setUint32(this.length,v,true);this.length+=4;}
  u16(v){this.reserve(2);new DataView(this.bytes.buffer).setUint16(this.length,v,true);this.length+=2;}
  result(){return this.bytes.subarray(0,this.length);}
}
function readVarint(bytes,at){
  let v=0,shift=0,b;
  do{if(at.i>=bytes.length)throw new ZimError('Truncated full-text index');b=bytes[at.i++];v+=(b&0x7f)*2**shift;shift+=7;}while(b&0x80);
  return v;
}

// Building --------------------------------------------------------------------------------------

// The archive's HTML articles in cluster order, so each cluster is decompressed once.
async function articles(archive){
  const list=await archive.articleListByTitle(),out=[];
  const add=e=>{if(e.kind==='content'&&/^text\/html/.test(e.mimetype))out.push(e);};
  if(list)for(let i=0;i<list.length;i++)add(await archive.entryAt(await list.get(i)));
  else{
    const {start,end}=await archive.namespaceRange(archive.newNamespaceScheme?'C':'A');
    for(let i=start;i<end;i++)add(await archive.entryAt(i));
  }
  return out.sort((a,b)=>a.cluster-b.cluster||a.blob-b.blob);
}

// UTF-8 byte order, which is code-point order. Plain < compares UTF-16 code units, which puts
// supplementary characters (surrogate pairs) before U+E000-U+FFFF.
function compareCodePoints(a,b){
  const n=Math.min(a.length,b.length);
  for(let i=0;i<n;i++){
    const x=a.charCodeAt(i),y=b.charCodeAt(i);
    if(x===y)continue;
    const sx=x>=0xd800&&x<0xe000,sy=y>=0xd800&&y<0xe000;
    return sx===sy?x-y:sx?1:-1;
  }
  return a.length-b.length;
}

// Reads every article and returns the serialised index. onProgress(done, total) is called per
// cluster; signal aborts between clusters.
export async function buildFullTextIndex(archive,{onProgress,signal}={}){
  const entries=await articles(archive),decoder=new TextDecoder();
  const vocabulary=new Map(),docs=new Uint32Array(entries.length),lengths=new Uint16Array(entries.length);
  let total=0;
  for(let doc=0;doc<entries.length;doc++){
    const entry=entries[doc];
    if(doc&&entry.cluster!==entries[doc-1].cluster){signal?.throwIfAborted();onProgress?.(doc,entries.length);}
    const body=terms(articleText(decoder.decode(await archive.content(entry)))),title=new Set(terms(entry.title));
    const counts=new Map();
    for(const t of body)counts.set(t,(counts.get(t)??0)+1);
    for(const t of title)if(!counts.has(t))counts.set(t,0);
    for(const [t,tf] of counts){
      let p=vocabulary.get(t);
      if(!p)vocabulary.set(t,p={writer:new ByteWriter(8),df:0,last:0});
      p.writer.varint(doc-p.last);p.writer.varint(Math.min(tf,255)<<1|title.has(t));p.last=doc;p.df++;
    }
    docs[doc]=entry.index;lengths[doc]=Math.min(body.length,65535);total+=body.length;
  }
  onProgress?.(entries.length,entries.length);
  const sorted=[...vocabulary.keys()].sort(compareCodePoints);
  const blocks=new ByteWriter(1<<16),blockIndex=new ByteWriter(1<<12);
  let previous=new Uint8Array(0),postingsLength=0;
  sorted.forEach((t,i)=>{
    const p=vocabulary.get(t),bytes=encodeUtf8(t);
    if(i%BLOCK_SIZE===0){blockIndex.u32(blocks.length);blockIndex.u32(postingsLength);blockIndex.varint(bytes.length);blockIndex.raw(bytes);previous=new Uint8Array(0);}
    let shared=0;while(shared<previous.length&&shared<bytes.length&&previous[shared]===bytes[shared])shared++;
    blocks.varint(shared);blocks.varint(bytes.length-shared);blocks.raw(bytes.subarray(shared));
    blocks.varint(p.df);blocks.varint(p.writer.length);postingsLength+=p.writer.length;
    previous=bytes;
  });
  const docsPos=HEADER_SIZE,blockIndexPos=docsPos+entries.length*6,blocksPos=blockIndexPos+blockIndex.length;
  const postingsPos=blocksPos+blocks.length,size=postingsPos+postingsLength;
  if(size>0xffffffff)throw new ZimError('The full-text index would exceed 4 GiB');
  const out=new Uint8Array(size),view=new DataView(out.buffer);
  view.setUint32(0,INDEX_MAGIC,true);view.setUint16(4,INDEX_VERSION,true);
  view.setUint32(8,entries.length,true);view.setUint32(12,sorted.length,true);
  view.setFloat32(16,entries.length?total/entries.length:0,true);view.setUint32(20,BLOCK_SIZE,true);
  [docsPos,blockIndexPos,blockIndex.length,blocksPos,postingsPos].forEach((v,i)=>view.setUint32(24+i*4,v,true));
  out.set(archive.header.uuid,44);
  for(let i=0;i<entries.length;i++){view.setUint32(docsPos+i*6,docs[i],true);view.setUint16(docsPos+i*6+4,lengths[i],true);}
  out.set(blockIndex.result(),blockIndexPos);out.set(blocks.result(),blocksPos);
  // Posting lists go straight into place, each freed once copied.
  let at=postingsPos;
  for(const t of sorted){const list=vocabulary.get(t).writer.result();out.set(list,at);at+=list.length;vocabulary.delete(t);}
  return out;
}

// Searching -------------------------------------------------------------------------------------

const K1=1.2,B=0.75,TITLE_WEIGHT=2,CANDIDATES=40,SNIPPET_CHARS=240;

export class FullTextIndex{
  // source: any reader source ({size, read(offset,length)}). With an archive, the index must have
  // been built from it.
  static async open(source,archive,options={}){
    const store=new PagedStore(source,{pageSize:4096,pages:256,...options});
    if(store.size<HEADER_SIZE)throw new ZimError('Invalid full-text index: file is too small');
    const h=await store.slice(0,HEADER_SIZE),view=new DataView(h.buffer,h.byteOffset,HEADER_SIZE);
    if(u32(h,0)!==INDEX_MAGIC)throw new ZimError('Invalid full-text index: bad magic number');
    if(u16(h,4)!==INDEX_VERSION)throw new ZimError('Unsupported full-text index version '+u16(h,4));
    const header={docCount:u32(h,8),termCount:u32(h,12),averageLength:view.getFloat32(16,true),blockSize:u32(h,20),
      docsPos:u32(h,24),blockIndexPos:u32(h,28),blockIndexLength:u32(h,32),blocksPos:u32(h,36),postingsPos:u32(h,40),uuid:h.slice(44,60)};
    if(header.postingsPos>store.size||header.blocksPos>header.postingsPos||header.docsPos+header.docCount*6>header.blockIndexPos)
      throw new ZimError('Invalid full-text index: sections out of bounds');
    if(archive&&!header.uuid.every((b,i)=>b===archive.header.uuid[i]))throw new ZimError('The full-text index was built from a different archive');
    const raw=await store.slice(header.blockIndexPos,header.blockIndexLength),blocks=[],at={i:0};
    while(at.i<raw.length){
      const offset=u32(raw,at.i),postings=u32(raw,at.i+4);at.i+=8;
      const n=readVarint(raw,at),first=raw.slice(at.i,at.i+n);at.i+=n;
      blocks.push({offset,postings,first});
    }
    return new FullTextIndex(store,header,blocks,archive);
  }
  constructor(store,header,blocks,archive){Object.assign(this,{store,header,blocks,archive});this.lengths=null;}
  get docCount(){return this.header.docCount;}
  close(){this.store.close();}

  // {df, offset, length} of a term's posting list, or null.
  async lookup(text){
    const want=encodeUtf8(text),blocks=this.blocks;
    let low=0,high=blocks.length;
    while(low<high){const mid=(low+high)>>>1;if(compareBytes(blocks[mid].first,want)<=0)low=mid+1;else high=mid;}
    const b=low-1;
    if(b<0)return null;
    const end=b+1<blocks.length?blocks[b+1].offset:this.header.postingsPos-this.header.blocksPos;
    const bytes=await this.store.slice(this.header.blocksPos+blocks[b].offset,end-blocks[b].offset);
    let previous=new Uint8Array(0),postings=blocks[b].postings;
    for(const at={i:0};at.i<bytes.length;){
      const shared=readVarint(bytes,at),n=readVarint(bytes,at),current=new Uint8Array(shared+n);
      current.set(previous.subarray(0,shared));current.set(bytes.subarray(at.i,at.i+n),shared);at.i+=n;
      const df=readVarint(bytes,at),length=readVarint(bytes,at),order=compareBytes(current,want);
      if(order===0)return {df,offset:this.header.postingsPos+postings,length};
      if(order>0)return null;
      postings+=length;previous=current;
    }
    return null;
  }
  async docLengths(){
    if(!this.lengths){
      const bytes=await this.store.slice(this.header.docsPos,this.header.docCount*6),out=new Uint16Array(this.header.docCount);
      for(let i=0;i<out.length;i++)out[i]=u16(bytes,i*6+4);
      this.lengths=out;
    }
    return this.lengths;
  }
  async entryIndex(doc){return u32(await this.store.slice(this.header.docsPos+doc*6,4),0);}

  // Ranked documents for a query: [{doc, entryIndex, score}].
  async rank(text,{limit=CANDIDATES}={}){
    const all=[...new Set(terms(text))],content=all.filter(t=>!STOP.has(t)),query=content.length?content:all;
    if(!query.length||!this.header.docCount)return [];
    const n=this.header.docCount,lengths=await this.docLengths(),avg=this.header.averageLength||1;
    const scores=new Float32Array(n),matched=new Uint8Array(n);
    for(const t of query){
      const hit=await this.lookup(t);
      if(!hit)continue;
      const idf=Math.log(1+(n-hit.df+0.5)/(hit.df+0.5)),bytes=await this.store.slice(hit.offset,hit.length);
      for(let at={i:0},doc=0;at.i<bytes.length;){
        doc+=readVarint(bytes,at);
        const v=readVarint(bytes,at),tf=v>>>1,norm=K1*(1-B+B*lengths[doc]/avg);
        scores[doc]+=idf*(tf*(K1+1)/(tf+norm)+(v&1)*TITLE_WEIGHT);matched[doc]++;
      }
    }
    // Keep the best `limit` by score, weighted by the share of query terms each matched.
    const top=[];
    for(let doc=0;doc<n;doc++){
      if(!matched[doc])continue;
      const share=matched[doc]/query.length,score=scores[doc]*share*share;
      if(top.length<limit){top.push({doc,score});if(top.length===limit)top.sort((a,b)=>b.score-a.score);}
      else if(score>top[limit-1].score){top[limit-1]={doc,score};for(let i=limit-1;i>0&&top[i].score>top[i-1].score;i--)[top[i],top[i-1]]=[top[i-1],top[i]];}
    }
    top.sort((a,b)=>b.score-a.score);
    for(const r of top)r.entryIndex=await this.entryIndex(r.doc);
    return Object.assign(top,{terms:query});
  }

  // [{title, path, snippet}] for a query, best first.
  async search(text,{numResults=10}={}){
    const archive=this.archive,ranked=await this.rank(text,{limit:Math.max(CANDIDATES,numResults)});
    if(!ranked.length)return [];
    const query=ranked.terms,phrase=query.join(' ');
    // Reorder candidates by how well their titles match: the article named by the query first.
    for(const r of ranked){
      r.entry=await archive.entryAt(r.entryIndex);
      const title=terms(r.entry.title).filter(t=>!STOP.has(t)),covered=query.filter(t=>title.includes(t)).length;
      const exact=title.join(' ')===phrase;
      r.final=r.score*(1+(exact?1:0)+0.5*covered/query.length*(covered===title.length?1:0.5));
    }
    ranked.sort((a,b)=>b.final-a.final);
    const out=[];
    for(const r of ranked.slice(0,numResults)){
      const html=new TextDecoder().decode(await archive.content(r.entry));
      out.push({title:r.entry.title,path:archive.pathOf(r.entry),snippet:snippet(articleText(html),query)});
    }
    return out;
  }
}

// The window of article text with the most distinct query terms, trimmed to word boundaries.
export function snippet(text,query,{maxChars=SNIPPET_CHARS}={}){
  const want=new Set(query),words=[];
  for(const m of text.matchAll(WORD)){const t=term(m[0]);words.push({start:m.index,end:m.index+m[0].length,hit:t&&want.has(t)?t:null});}
  if(!words.length)return '';
  let best={score:-1,from:0};
  for(let i=0;i<words.length;i++){
    if(i&&!words[i].hit)continue;
    const seen=new Set();let count=0;
    for(let j=i;j<words.length&&words[j].end-words[i].start<=maxChars;j++)if(words[j].hit){seen.add(words[j].hit);count++;}
    const score=seen.size*4+Math.min(count,8)-i/words.length;
    if(score>best.score)best={score,from:i};
  }
  // Start a little before the first hit, at a sentence start when one is close.
  let from=words[best.from].start;
  const lineStart=text.lastIndexOf('\n',from)+1,sentence=Math.max(lineStart,text.lastIndexOf('. ',from)+2);
  if(best.from>0&&from-sentence<maxChars/3)from=sentence;else if(best.from>0)from=words[Math.max(0,best.from-3)].start;
  let end=from;
  for(const w of words)if(w.start>=from&&w.end-from<=maxChars)end=w.end;
  const body=text.slice(from,end).replace(/\s+/gu,' ').trim();
  return (from>0&&from!==lineStart?'…':'')+body+(end<text.length?'…':'');
}
