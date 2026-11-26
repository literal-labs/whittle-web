// Drop-in replacement for the libzim-wasm worker's message protocol, backed by the permissive
// reader in zim-reader.mjs. Each request carries a MessagePort; the reply (or {error}) goes there.
//
//   {action:'init', files:[File], opfs?:{directory,name}}       -> 'runtime initialized'
//   {action:'getEntryByPath', path, follow}                     -> {content, mimetype, isRedirect, path, title}
//        not found: {content:empty, mimetype:'unknown', isRedirect:false}
//        unfollowed redirect: {content:empty, isRedirect:true, redirectPath}
//   {action:'suggest', text, numResults}                        -> {suggestions:[{title,path}]}
//   {action:'searchWithSnippets'|'search', text, numResults}    -> {results:[{title,path,snippet?}], fullText}
//        without a full-text provider: title search (zim-suggest.mjs searchTitles), no snippets,
//        fullText:false
//   {action:'getArticleCount'}                                  -> number
//   {action:'stats'}                                            -> reader cache counters
//
// `opfs` names the saved pack in origin-private storage. When the browser supports read-only
// FileSystemSyncAccessHandles the worker reads through one; otherwise, and for any File that did
// not come from OPFS, it reads slices of the File.
import {ZimArchive,blobSource,syncHandleSource} from './zim-reader.mjs';
import {suggest,searchTitles,titleIndex} from './zim-suggest.mjs';

let archive=null,fullText=null,sourceKind=null;

// Full-text search providers, keyed by init's fullText.type.
// TODO(pagefind): the archives' Xapian full-text index has no permissively licensed reader, so
// search falls back to title search (fullText:false), which only finds articles whose title
// starts with a query word and returns no snippets. The plan is a Pagefind index generated per pack
// and hosted next to it. A provider factory receives (options, archive) and returns
// {search(text,{numResults}) -> Promise<[{title,path,snippet}]>}, where path is what
// getEntryByPath accepts. Register it here and pass {fullText:{type:'pagefind',...}} on init.
const fullTextProviders={
  pagefind:async()=>{throw Error('Pagefind full-text search is not implemented yet.');}
};

async function openSource({files,opfs}){
  if(opfs&&'mode' in (self.FileSystemSyncAccessHandle?.prototype??{})){
    // Only with read-only mode: an exclusive handle would lock the pack against other readers.
    try{
      const dir=await (await navigator.storage.getDirectory()).getDirectoryHandle(opfs.directory);
      const handle=await (await dir.getFileHandle(opfs.name)).createSyncAccessHandle({mode:'read-only'});
      if(handle.mode==='read-only'&&(!files?.[0]||handle.getSize()===files[0].size)){sourceKind='opfs-sync';return syncHandleSource(handle);}
      handle.close();
    }catch{}
  }
  if(!files?.length)throw Error('No archive was provided.');
  // Split archives (.zimaa, .zimab, ...) are read as one; a Blob of Files copies nothing.
  const parts=[...files].sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0);
  sourceKind='blob';
  return blobSource(parts.length===1?parts[0]:new Blob(parts));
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

async function handle(data){
  const {action}=data??{};
  if(action==='init'){
    archive?.close();archive=null;fullText=null;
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
    const result=await handle(data);
    reply.postMessage(result,result?.content?.buffer?[result.content.buffer]:[]);
  }catch(e){reply.postMessage({error:e?.message??String(e)});}
};
