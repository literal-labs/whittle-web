// Drop-in replacement for the libzim-wasm worker's message protocol, backed by the permissive
// reader in zim-reader.mjs. Each request carries a MessagePort; the reply (or {error}) goes there.
//
//   {action:'init', files:[File], opfs?:{directory,name}}       -> 'runtime initialized'
//   {action:'getEntryByPath', path, follow}                     -> {content, mimetype, isRedirect, path, title}
//        not found: {content:empty, mimetype:'unknown', isRedirect:false}
//        unfollowed redirect: {content:empty, isRedirect:true, redirectPath}
//   {action:'suggest', text, numResults}                        -> {suggestions:[{title,path}]}
//   {action:'searchWithSnippets'|'search', text, numResults}    -> {results:[{title,path,snippet?}], fullText}
//        with a full-text index: ranked article text matches, plain-text snippets, fullText:true;
//        without one: title search (zim-suggest.mjs searchTitles), no snippets, fullText:false
//   {action:'buildFullText', opfs?:{directory,name}, ifMissing?} -> {documents, terms, bytes}
//        indexes every article (zim-fulltext.mjs), saves the index to OPFS when named, and uses
//        it for later searches; with ifMissing, an index already open from init is kept. Sends
//        {progress:[done,total]} on the same port while it works.
//   {action:'getArticleCount'}                                  -> number
//   {action:'stats'}                                            -> reader cache counters
//
// `opfs` names the saved pack in origin-private storage. When the browser supports read-only
// FileSystemSyncAccessHandles the worker reads through one; otherwise, and for any File that did
// not come from OPFS, it reads slices of the File.
import {ZimArchive,blobSource,bytesSource,syncHandleSource} from './zim-reader.mjs';
import {suggest,searchTitles,titleIndex} from './zim-suggest.mjs';
import {FullTextIndex,buildFullTextIndex} from './zim-fulltext.mjs';

let archive=null,fullText=null,sourceKind=null;

// Full-text search providers, keyed by init's fullText.type. A factory receives (options, archive)
// and returns {search(text,{numResults}) -> Promise<[{title,path,snippet}]>}, where path is what
// getEntryByPath accepts, or null when it cannot serve this archive (search then falls back to
// titles and reports fullText:false).
const fullTextProviders={
  // Our own index (zim-fulltext.mjs), saved in OPFS by buildFullText: {type:'index', directory, name}.
  // A missing, stale or corrupt index is treated as absent.
  index:async({directory,name},archive)=>{
    const source=await opfsSource({directory,name});
    if(!source)return null;
    try{return await FullTextIndex.open(source,archive);}catch{source.close?.();return null;}
  }
};

// A read-only source over an OPFS file: a synchronous access handle where the browser allows
// read-only ones (an exclusive handle would lock the file against other readers), else the File.
async function opfsSource({directory,name,size}){
  if(!globalThis.navigator?.storage?.getDirectory)return null;
  let file;
  try{file=await (await (await navigator.storage.getDirectory()).getDirectoryHandle(directory)).getFileHandle(name);}catch{return null;}
  if('mode' in (self.FileSystemSyncAccessHandle?.prototype??{})){
    try{
      const handle=await file.createSyncAccessHandle({mode:'read-only'});
      if(handle.mode==='read-only'&&(size===undefined||handle.getSize()===size))return Object.assign(syncHandleSource(handle),{kind:'opfs-sync'});
      handle.close();
    }catch{}
  }
  return Object.assign(blobSource(await file.getFile()),{kind:'blob'});
}

async function openSource({files,opfs}){
  if(opfs){
    const source=await opfsSource({...opfs,size:files?.[0]?.size});
    if(source?.kind==='opfs-sync'){sourceKind='opfs-sync';return source;}
  }
  if(!files?.length)throw Error('No archive was provided.');
  // Split archives (.zimaa, .zimab, ...) are read as one; a Blob of Files copies nothing.
  const parts=[...files].sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0);
  sourceKind='blob';
  return blobSource(parts.length===1?parts[0]:new Blob(parts));
}

// Builds the index, saves it when opfs names a file, and switches search to it.
async function buildFullText({opfs,ifMissing},progress){
  if(ifMissing&&fullText)return {documents:fullText.docCount,terms:fullText.header.termCount,bytes:fullText.store.size};
  let last=0;
  const index=await buildFullTextIndex(archive,{onProgress(done,total){
    if(done===total||performance.now()-last>250){last=performance.now();progress({progress:[done,total]});}
  }});
  if(opfs){
    const dir=await (await navigator.storage.getDirectory()).getDirectoryHandle(opfs.directory,{create:true});
    // A writable stream replaces the file atomically when it closes.
    const writer=await (await dir.getFileHandle(opfs.name,{create:true})).createWritable();
    try{await writer.write(index);await writer.close();}catch(e){await writer.abort().catch(()=>{});throw e;}
  }
  fullText?.close?.();
  fullText=await FullTextIndex.open(bytesSource(index),archive);
  return {documents:fullText.docCount,terms:fullText.header.termCount,bytes:index.length};
}

const empty=()=>new Uint8Array(0);
async function getEntry(path,follow){
  const entry=await archive.entryByPath(String(path));
  if(!entry)return {content:empty(),mimetype:'unknown',isRedirect:false};
  const isRedirect=entry.kind==='redirect';
  if(isRedirect&&!follow)return {content:empty(),isRedirect,redirectPath:archive.pathOf(await archive.entryAt(entry.redirectIndex))};
  const target=await archive.resolve(entry);
  if(target.kind!=='content')return {content:empty(),mimetype:'unknown',isRedirect};
  // Copy out of the cluster cache so the buffer can be transferred.
  const content=(await archive.content(target)).slice();
  return {content,mimetype:target.mimetype,isRedirect,path:archive.pathOf(target),title:target.title};
}

async function search(text,numResults,snippets){
  if(fullText){
    const results=await fullText.search(String(text),{numResults});
    return {results:snippets?results:results.map(r=>({...r,snippet:null})),fullText:true};
  }
  const results=(await searchTitles(archive,text,numResults)).map(r=>snippets?r:{...r,snippet:null});
  return {results,fullText:false};
}

async function handle(data,progress){
  const {action}=data??{};
  if(action==='init'){
    archive?.close();archive=null;fullText?.close?.();fullText=null;
    archive=await ZimArchive.open(await openSource(data));
    if(data.fullText){
      const factory=fullTextProviders[data.fullText.type];
      if(!factory)throw Error('Unknown full-text provider: '+data.fullText.type);
      fullText=await factory(data.fullText,archive);
    }
    return 'runtime initialized';
  }
  if(!archive)throw Error('The archive is not open. Send init first.');
  if(action==='getEntryByPath')return getEntry(data.path,data.follow);
  if(action==='buildFullText')return buildFullText(data,progress);
  if(action==='suggest')return {suggestions:await suggest(archive,data.text,data.numResults??10)};
  if(action==='searchWithSnippets')return search(data.text,data.numResults??10,true);
  if(action==='search')return search(data.text,data.numResults??10,false);
  if(action==='getArticleCount')return (await titleIndex(archive))?.articlesOnly?(await titleIndex(archive)).listing.length:archive.entryCount;
  if(action==='stats')return {source:sourceKind,store:{...archive.store.stats},reader:{...archive.stats},clustersCached:archive.clusters.size};
  return 'invalid action';
}

self.onmessage=async({data,ports})=>{
  const reply=ports?.[0]??self;
  try{
    const result=await handle(data,message=>reply.postMessage(message));
    reply.postMessage(result,result?.content?.buffer?[result.content.buffer]:[]);
  }catch(e){reply.postMessage({error:e?.message??String(e)});}
};
