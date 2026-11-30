// A ZIM archive reader for the browser and Node.
// Ported from the Rust crate zim by Friedel Ziegelmayer and Andrew Chin, MIT/Apache-2.0,
// https://github.com/dignifiedquire/zim at 82b897e479254601efdabc0f37c1cb9e7e20f7d3 (v0.5.0):
// zim.rs, cluster.rs, directory_entry.rs and namespace.rs, with the openZIM format documentation
// at https://wiki.openzim.org/wiki/ZIM_file_format. Differences from the crate: reads are async
// slices rather than a memory map, decompressed clusters live in a bounded LRU, and LZMA2 (xz)
// clusters are rejected with ZimUnsupportedError instead of decoded.
import {decompress as zstdDecompress} from '../../assets/fzstd.mjs';
import {PagedStore,ZimError,u16,u32,u64} from './zim-store.mjs';
import {Md5} from './md5.mjs';
export {ZimError};
export {blobSource,syncHandleSource,bytesSource} from './zim-store.mjs';

export class ZimUnsupportedError extends ZimError{constructor(message){super(message);this.name='ZimUnsupportedError';}}

// Magic number to recognise the file format.
export const ZIM_MAGIC_NUMBER=72173914;
// The header up to and including checksumPos. The MIME type list follows it directly.
const HEADER_SIZE=80;
// Path of the well known main page entry, in the W namespace.
const MAIN_PAGE='mainPage';
// Every entry ordered by title. Removed from the format in version 6.3.
const LISTING_TITLE_ORDERED_V0='listing/titleOrdered/v0';
// Article entries ordered by title. Added in version 6.1.
const LISTING_TITLE_ORDERED_V1='listing/titleOrdered/v1';
// A redirect may point at another redirect, but a chain this long is a loop.
const MAX_REDIRECT_HOPS=50;
// How much of the archive one directory entry may occupy. Its size is only known once parsed,
// so a small window is tried first and widened to this when a string runs past it.
const MAX_DIRENT_SIZE=64*1024,DIRENT_WINDOW=512;
// How far the MIME type list may extend past mimeListPos.
const MAX_MIME_LIST_SIZE=64*1024;

export const Compression={None:1,Lzma2:4,Zstd:5};
const REDIRECT=0xffff,LINK_TARGET=0xfffe,DELETED=0xfffd;
const utf8Decoder=new TextDecoder('utf-8',{fatal:true});
const utf8={decode(bytes){try{return utf8Decoder.decode(bytes);}catch{throw new ZimError('Invalid UTF-8 in archive string');}}};
export const encodeUtf8=text=>new TextEncoder().encode(text);

// Namespace bytes. The new scheme (6.1+) uses C, M, W and X; the rest are the old scheme.
export const Namespace={Layout:'-',Articles:'A',ArticleMetaData:'B',UserContent:'C',ImagesFile:'I',ImagesText:'J',
  Metadata:'M',CategoriesText:'U',CategoriesArticleList:'V',CategoriesArticle:'W',FulltextIndex:'X'};
const nsByte=ns=>typeof ns==='number'?ns:ns.charCodeAt(0);

// Lexicographic comparison of byte strings, which is how entries are ordered (UTF-8 byte order,
// not UTF-16 code unit order).
export function compareBytes(a,b){
  const n=Math.min(a.length,b.length);
  for(let i=0;i<n;i++)if(a[i]!==b[i])return a[i]-b[i];
  return a.length-b.length;
}

export function parseHeader(bytes){
  if(bytes.length<HEADER_SIZE)throw new ZimError('Invalid header: file is smaller than the header');
  if(u32(bytes,0)!==ZIM_MAGIC_NUMBER)throw new ZimError('Invalid magic number: this is not a ZIM archive');
  const versionMajor=u16(bytes,4);
  if(versionMajor!==5&&versionMajor!==6)throw new ZimError('Invalid major version: '+versionMajor+', must be 5 or 6');
  const titlePtrPos=u64(bytes,40),mainPage=u32(bytes,64),layoutPage=u32(bytes,68);
  return {
    versionMajor,versionMinor:u16(bytes,6),uuid:bytes.slice(8,24),
    articleCount:u32(bytes,24),clusterCount:u32(bytes,28),
    urlPtrPos:u64(bytes,32),
    // Deprecated, and optional in newer versions.
    titlePtrPos:titlePtrPos===Infinity?null:titlePtrPos,
    clusterPtrPos:u64(bytes,48),mimeListPos:u64(bytes,56),
    mainPage:mainPage===0xffffffff?null:mainPage,layoutPage:layoutPage===0xffffffff?null:layoutPage,
    checksumPos:u64(bytes,72)
  };
}

// Rejects headers whose offsets cannot describe a readable archive, so contradictory offsets
// fail at open rather than as an out-of-bounds read against an unrelated structure.
export function sanityCheck(h,fileLen){
  const bad=what=>{throw new ZimError('Invalid header: '+what);};
  // Every writer emits exactly 80; anything else would read the MIME list from another structure.
  if(h.mimeListPos!==HEADER_SIZE)bad('mimeListPos is not the header size');
  // titlePtrPos is deliberately absent: a stale one leaves the archive readable via the listings.
  if(h.urlPtrPos<h.mimeListPos)bad('pathPtrPos precedes mimeListPos');
  if(h.clusterPtrPos<h.mimeListPos)bad('clusterPtrPos precedes mimeListPos');
  if(h.checksumPos<h.mimeListPos)bad('checksumPos precedes mimeListPos');
  // The checksum is always the final 16 bytes; the last cluster's extent derives from it.
  if(h.checksumPos+16!==fileLen)bad('checksumPos is not 16 bytes before the end of file');
  if((h.articleCount===0)!==(h.clusterCount===0))bad('entryCount and clusterCount disagree about being empty');
  if(h.clusterCount>h.articleCount)bad('clusterCount exceeds entryCount');
  if(h.urlPtrPos+h.articleCount*8>fileLen)bad('path pointer list runs past the end of file');
  if(h.clusterPtrPos+h.clusterCount*8>fileLen)bad('cluster pointer list runs past the end of file');
}

export function parseMimeList(bytes){
  const types=[];
  for(let at=0;at<bytes.length;){
    const end=bytes.indexOf(0,at);
    if(end<0)throw new ZimError('Unterminated MIME type list');
    if(end===at)break;
    types.push(utf8.decode(bytes.subarray(at,end)));at=end+1;
  }
  return types;
}

// Parses a directory entry. Returns null when a string is not terminated inside `bytes`, so the
// caller can retry with a wider window.
export function parseDirent(bytes,mimeTypes,index){
  if(bytes.length<12)return null;
  const mimeIndex=u16(bytes,0),parameterLen=bytes[2],namespace=String.fromCharCode(bytes[3]),revision=u32(bytes,4);
  let kind,mimetype=null,at=8,redirectIndex=null,cluster=null,blob=null;
  if(mimeIndex===REDIRECT){kind='redirect';redirectIndex=u32(bytes,8);at=12;}
  else if(mimeIndex===LINK_TARGET)kind='linktarget';
  else if(mimeIndex===DELETED)kind='deleted';
  else{
    if(mimeIndex>=mimeTypes.length)throw new ZimError('Unknown mimetype '+mimeIndex+' in entry '+index);
    if(bytes.length<16)return null;
    kind='content';mimetype=mimeTypes[mimeIndex];cluster=u32(bytes,8);blob=u32(bytes,12);at=16;
  }
  const pathEnd=bytes.indexOf(0,at);if(pathEnd<0)return null;
  const titleEnd=bytes.indexOf(0,pathEnd+1);if(titleEnd<0)return null;
  const pathBytes=bytes.slice(at,pathEnd);
  const path=utf8.decode(pathBytes),title=utf8.decode(bytes.subarray(pathEnd+1,titleEnd));
  return {index,kind,mimeIndex,mimetype,namespace,parameterLen,revision,path,pathBytes,
    // An empty title means the path is the title.
    title:title||path,rawTitle:title,redirectIndex,cluster,blob};
}

export function compressionFrom(raw){
  // 0 is Zeno's obsolete spelling of "no compression".
  if(raw===0||raw===1)return Compression.None;
  if(raw===2||raw===3)throw new ZimUnsupportedError('Compression '+raw+' was removed from the ZIM format and is not readable');
  if(raw===4)return Compression.Lzma2;
  if(raw===5)return Compression.Zstd;
  throw new ZimError('Unknown compression: '+raw);
}

// The low nibble is the compression; bit 4 marks extended (64-bit) blob offsets.
export function parseClusterInfo(byte){return {extended:!!(byte&0x10),compression:compressionFrom(byte&0x0f)};}

// The offset table holds one offset per blob plus the end of the data area, relative to the
// table's start, so the first offset is also the table's size.
export function blobTableSize(bytes,extended){
  const width=extended?8:4;
  if(bytes.length<width)throw new ZimError('Cluster has a malformed blob offset table');
  const first=extended?u64(bytes,0):u32(bytes,0);
  if(first<width||first%width)throw new ZimError('Cluster has a malformed blob offset table');
  return first;
}
export function parseBlobList(bytes,extended){
  const width=extended?8:4,size=blobTableSize(bytes,extended);
  if(bytes.length<size)throw new ZimError('Cluster has a malformed blob offset table');
  const out=new Array(size/width);
  for(let i=0,prev=0;i<out.length;i++){
    const offset=extended?u64(bytes,i*width):u32(bytes,i*width);
    if(offset<prev)throw new ZimError('Cluster has a malformed blob offset table');
    out[i]=prev=offset;
  }
  return out;
}

// A cluster's blobs. Compressed clusters are decompressed once and every blob is a view into
// that buffer. Uncompressed clusters hold the title listings and search indexes, which can be
// large, so only their offset table is read and each blob is a ranged read.
class Cluster{
  constructor(store,index,start,end,info,offsets,data){
    Object.assign(this,{store,index,start,end,...info,offsets,data});
    this.bytes=(data?.length??0)+offsets.length*8;
  }
  get blobCount(){return Math.max(0,this.offsets.length-1);}
  range(i){
    if(!Number.isInteger(i)||i<0||i+1>=this.offsets.length)throw new ZimError('Blob '+i+' is out of bounds in cluster '+this.index);
    const from=this.offsets[i],to=this.offsets[i+1],limit=this.data?this.data.length:this.end-this.start-1;
    if(to>limit)throw new ZimError('Blob '+i+' runs past the end of cluster '+this.index);
    return {from,length:to-from};
  }
  async blob(i){
    const {from,length}=this.range(i);
    return this.data?this.data.subarray(from,from+length):this.store.slice(this.start+1+from,length);
  }
}

// Entry indices ordered by title, one u32 each, decoded on demand.
class Listing{
  constructor(length,get){this.length=length;this.get=get;}
}

export class ZimArchive{
  static async open(source,options={}){
    const store=new PagedStore(source,options);
    if(store.size<HEADER_SIZE)throw new ZimError('Invalid header: file is smaller than the header');
    const header=parseHeader(await store.slice(0,HEADER_SIZE));
    sanityCheck(header,store.size);
    // Read from mimeListPos rather than assuming the header length.
    const mimeTypes=parseMimeList(await store.sliceUpTo(header.mimeListPos,MAX_MIME_LIST_SIZE));
    const checksum=(await store.slice(header.checksumPos,16)).slice();
    return new ZimArchive(store,header,mimeTypes,checksum,options);
  }
  constructor(store,header,mimeTypes,checksum,{clusterCache=8,clusterCacheBytes=96<<20,entryCache=4096}={}){
    Object.assign(this,{store,header,mimeTypes,checksum});
    this.clusters=new Map();this.clusterLoads=new Map();this.clusterLimit={count:clusterCache,bytes:clusterCacheBytes};
    this.entries=new Map();this.entryLimit=entryCache;
    this.stats={clusterHits:0,clusterMisses:0,decompressMs:0};
  }
  get size(){return this.store.size;}
  get entryCount(){return this.header.articleCount;}
  // Format 6.1 introduced the new namespace scheme, where content lives under C without a
  // namespace prefix in its path.
  get newNamespaceScheme(){return this.header.versionMajor===6&&this.header.versionMinor>=1;}

  async pointer(base,idx,count){
    if(!Number.isInteger(idx)||idx<0||idx>=count)throw new ZimError('Index '+idx+' is out of bounds');
    return u64(await this.store.slice(base+idx*8,8),0);
  }
  // The directory entry at `idx` in path order.
  async entryAt(idx){
    const hit=this.entries.get(idx);
    if(hit){this.entries.delete(idx);this.entries.set(idx,hit);return hit;}
    const offset=await this.pointer(this.header.urlPtrPos,idx,this.header.articleCount);
    let window=await this.store.sliceUpTo(offset,DIRENT_WINDOW);
    let entry=parseDirent(window,this.mimeTypes,idx);
    if(!entry&&window.length===DIRENT_WINDOW){window=await this.store.sliceUpTo(offset,MAX_DIRENT_SIZE);entry=parseDirent(window,this.mimeTypes,idx);}
    if(!entry)throw new ZimError('Unterminated string in directory entry '+idx);
    this.entries.set(idx,entry);
    if(this.entries.size>this.entryLimit)this.entries.delete(this.entries.keys().next().value);
    return entry;
  }
  // Index of the first entry not ordered before namespace/path. Entries are ordered by the
  // namespace byte then the path's UTF-8 bytes, so this is a binary search over the pointer list.
  async lowerBound(namespace,path,low=0,high=this.header.articleCount){
    const ns=nsByte(namespace),target=typeof path==='string'?encodeUtf8(path):path;
    while(low<high){
      const mid=low+((high-low)>>>1),e=await this.entryAt(mid),b=e.namespace.charCodeAt(0);
      if(b<ns||b===ns&&compareBytes(e.pathBytes,target)<0)low=mid+1;else high=mid;
    }
    return low;
  }
  async findByPath(namespace,path){
    const idx=await this.lowerBound(namespace,path);
    if(idx<this.header.articleCount){
      const e=await this.entryAt(idx);
      if(e.namespace.charCodeAt(0)===nsByte(namespace)&&e.path===path)return idx;
    }
    return null;
  }
  async getByPath(namespace,path){const idx=await this.findByPath(namespace,path);return idx===null?null:this.entryAt(idx);}
  // The path an application sees, as the ZIM reference library reports it: new-scheme paths carry no namespace,
  // old-scheme paths always do ("A/Physics").
  pathOf(entry){return this.newNamespaceScheme?entry.path:entry.namespace+'/'+entry.path;}
  // Looks up a path as an application passes it. New scheme: the C namespace, retrying once
  // without a leading one-character namespace ("A/Foo" or "C/Foo" finds C/Foo), which keeps old
  // links working. Old scheme: the leading namespace, else the article namespace A.
  async entryByPath(path){
    const prefixed=/^(.)\/(.*)$/su.exec(path);
    if(this.newNamespaceScheme)
      return await this.getByPath(Namespace.UserContent,path)??(prefixed?await this.getByPath(Namespace.UserContent,prefixed[2]):null);
    return (prefixed?await this.getByPath(prefixed[1],prefixed[2]):null)??await this.getByPath(Namespace.Articles,path);
  }
  // Entry indices belonging to `namespace`, both ends located by binary search.
  async namespaceRange(namespace){
    const ns=nsByte(namespace);
    const start=await this.lowerBound(ns,'');
    const end=ns<255?await this.lowerBound(ns+1,'',start):this.header.articleCount;
    return {start,end};
  }
  // Follows a redirect chain, which may legally pass through other redirects.
  async resolve(entry){
    for(let hop=0;hop<MAX_REDIRECT_HOPS;hop++){
      if(entry.kind!=='redirect')return entry;
      entry=await this.entryAt(entry.redirectIndex);
    }
    throw new ZimError('Redirect chain did not terminate');
  }
  // The main page with its redirect followed. Prefers W/mainPage, falling back to the header.
  async mainPage(){
    let entry=await this.getByPath(Namespace.CategoriesArticle,MAIN_PAGE);
    if(!entry&&this.header.mainPage!==null)entry=await this.entryAt(this.header.mainPage);
    return entry?this.resolve(entry):null;
  }
  async metadata(name){
    const entry=await this.getByPath(Namespace.Metadata,name);
    return entry?this.content(entry):null;
  }
  async metadataKeys(){
    const {start,end}=await this.namespaceRange(Namespace.Metadata),keys=[];
    for(let i=start;i<end;i++)keys.push((await this.entryAt(i)).path);
    return keys;
  }
  // Content bytes of an entry, or null for a redirect or the deprecated linktarget/deleted
  // entries. Blobs of compressed clusters are views into the cached cluster; copy before transfer.
  async content(entry){
    if(entry.kind!=='content')return null;
    return (await this.cluster(entry.cluster)).blob(entry.blob);
  }
  async clusterOffset(idx){return this.pointer(this.header.clusterPtrPos,idx,this.header.clusterCount);}
  async cluster(idx){
    const hit=this.clusters.get(idx);
    if(hit){this.clusters.delete(idx);this.clusters.set(idx,hit);this.stats.clusterHits++;return hit;}
    let load=this.clusterLoads.get(idx);
    if(!load){
      load=this.loadCluster(idx).finally(()=>this.clusterLoads.delete(idx));
      this.clusterLoads.set(idx,load);
    }
    const cluster=await load;
    if(!this.clusters.has(idx)){
      this.clusters.set(idx,cluster);
      let bytes=0;for(const c of this.clusters.values())bytes+=c.bytes;
      while(this.clusters.size>1&&(this.clusters.size>this.clusterLimit.count||bytes>this.clusterLimit.bytes)){
        const [k,c]=this.clusters.entries().next().value;this.clusters.delete(k);bytes-=c.bytes;
      }
    }
    return cluster;
  }
  async loadCluster(idx){
    this.stats.clusterMisses++;
    const start=await this.clusterOffset(idx);
    // The last cluster runs up to the checksum, which is always the final 16 bytes.
    const end=idx+1<this.header.clusterCount?await this.clusterOffset(idx+1):this.header.checksumPos;
    if(end<=start)throw new ZimError('Cluster '+idx+' is out of bounds');
    const info=parseClusterInfo((await this.store.slice(start,1))[0]);
    // Extended clusters are only allowed in version 6.
    if(info.extended&&this.header.versionMajor!==6)throw new ZimError('Cluster extension requires major version 6');
    if(info.compression===Compression.None){
      const width=info.extended?8:4,size=blobTableSize(await this.store.slice(start+1,width),info.extended);
      if(size>end-start-1)throw new ZimError('Cluster has a malformed blob offset table');
      return new Cluster(this.store,idx,start,end,info,parseBlobList(await this.store.slice(start+1,size),info.extended),null);
    }
    if(info.compression===Compression.Lzma2)
      throw new ZimUnsupportedError('Unsupported compression (xz/LZMA2) in cluster '+idx+'. This reader decodes zstd and uncompressed clusters only; use a ZIM file written with zstd (all Kiwix releases since 2021).');
    const payload=await this.store.slice(start+1,end-start-1);
    const t=performance.now();
    let data;
    try{data=zstdDecompress(payload);}catch(e){throw new ZimError('Cluster '+idx+' could not be decompressed: '+e.message);}
    this.stats.decompressMs+=performance.now()-t;
    return new Cluster(this.store,idx,start,end,info,parseBlobList(data,info.extended),data);
  }

  async listing(path){
    const entry=await this.getByPath(Namespace.FulltextIndex,path);
    if(!entry||entry.kind!=='content')return null;
    const cluster=await this.cluster(entry.cluster),{from,length}=cluster.range(entry.blob);
    if(length%4)throw new ZimError('Listing entry has a malformed length');
    if(cluster.data){const data=cluster.data.subarray(from,from+length);return new Listing(length/4,async i=>u32(data,i*4));}
    return this.region(cluster.start+1+from,length/4);
  }
  region(base,count){
    return new Listing(count,async i=>{
      if(!Number.isInteger(i)||i<0||i>=count)throw new ZimError('Listing index '+i+' is out of bounds');
      return u32(await this.store.slice(base+i*4,4),0);
    });
  }
  // Article entries ordered by title (format 6.1+).
  articleListByTitle(){return this.listing(LISTING_TITLE_ORDERED_V1);}
  // Every entry ordered by title: the v0 listing, falling back to the header's title pointer
  // list. Version 6.3 removed both.
  async entryListByTitle(){
    const listing=await this.listing(LISTING_TITLE_ORDERED_V0);
    if(listing)return listing;
    const pos=this.header.titlePtrPos;
    // Checked here rather than at open, so a stale deprecated pointer cannot break the archive.
    if(pos===null||pos+this.header.articleCount*4>this.store.size)return null;
    return this.region(pos,this.header.articleCount);
  }

  // Computes the MD5 over everything before the stored checksum. Reads the whole archive in
  // bounded chunks, so it is optional and slow on large files.
  async verifyChecksum({chunk=8<<20,onProgress}={}){
    const md5=new Md5(),end=this.header.checksumPos;
    for(let at=0;at<end;at+=chunk){
      md5.update(await this.store.raw(at,Math.min(chunk,end-at)));
      onProgress?.(Math.min(at+chunk,end),end);
    }
    const got=md5.digest();
    return got.every((b,i)=>b===this.checksum[i]);
  }
  close(){this.clusters.clear();this.entries.clear();this.store.close();}
}
