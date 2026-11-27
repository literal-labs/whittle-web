import {hostConfig} from './host-config.mjs';
// Put the public release object at this path, or give its CORS-enabled HTTPS location
// as the hosting page's checkpointUrl (host-config.mjs).
export const releaseCheckpoint={
  name:'whittle-9b.whittlebin',url:hostConfig.checkpointUrl??'./checkpoints/whittle-9b.whittlebin',bytes:2470984844,
  sha256:'e3bf5b44a31e83d4e51e7d5d8ba9ba1b0f0fb0be93b12f9921b90a371e7e8969'
};
const cacheDir=async(release)=> (await navigator.storage.getDirectory()).getDirectoryHandle(release.directory??'whittle-checkpoints',{create:true});
export async function savedFile(release){return cached(await cacheDir(release),release);}
async function cached(dir,release){
  try{
    const receipt=JSON.parse(await (await (await dir.getFileHandle(release.sha256+'.json')).getFile()).text());
    const file=await (await dir.getFileHandle(release.sha256)).getFile();
    if(file.size===release.bytes && receipt.size===file.size && receipt.sha256===release.sha256 && receipt.modified===file.lastModified)
      return new File([file],release.name,{lastModified:file.lastModified});
  }catch(error){if(error.name!=='NotFoundError' && !(error instanceof SyntaxError))throw error;}
  return null;
}
export async function hasCachedCheckpoint(release=releaseCheckpoint){
  try{return !!await savedFile(release);}catch{return false;}
}
function verifyFile(file,signal,onProgress){
  signal.throwIfAborted();
  return new Promise((resolve,reject)=>{
    const worker=new Worker(new URL('../../bench/hash-worker.mjs',import.meta.url),{type:'module'});
    function finish(fn,value){signal.removeEventListener('abort',onAbort);worker.terminate();fn(value);}
    const onAbort=()=>finish(reject,signal.reason);
    signal.addEventListener('abort',onAbort,{once:true});
    worker.onerror=e=>finish(reject,Error(e.message||'Checkpoint verification failed'));
    worker.onmessage=({data})=>{
      if('percent' in data)onProgress('Verifying',file.size*data.percent/100,file.size);
      else if(data.error)finish(reject,Error(data.error));
      else finish(resolve,data.sha256);
    };
    worker.postMessage(file);
  });
}
const gigabytes=bytes=>(bytes/1e9).toFixed(1)+' GB';
function spaceError(release){
  return Error('This browser doesn\'t have room to save the model: it needs about '+gigabytes(release.bytes*1.05)+
    ' free. Free up disk space and press Download again, or choose a copy of the file on this device.');
}
function networkError(){
  return Error('The download stopped: the connection dropped. Press Download to continue from where it stopped.');
}
// Check there is room before downloading (browsers report an estimate).
async function checkSpace(bytes,release){
  try{
    const {quota,usage}=await navigator.storage.estimate();
    if(Number.isFinite(quota)&&Number.isFinite(usage)&&quota-usage<bytes*1.05)throw spaceError(release);
  }catch(error){if(error.message?.startsWith('This browser'))throw error;}
}

export async function acquireCheckpoint({signal,onProgress,release=releaseCheckpoint,source}){
  if(!navigator.storage?.getDirectory)throw Error('Browser storage is unavailable. Download the model file and choose it from your device.');
  const dir=await cacheDir(release);
  async function transfer(){
    signal.throwIfAborted();
    const local=await cached(dir,release);
    if(local)return local;
    const handle=await dir.getFileHandle(release.sha256,{create:true});
    // A download that stopped part-way (cancelled, or the connection dropped) left
    // what had arrived: continue from there with a Range request.
    let have=source?0:(await handle.getFile()).size;
    if(have>=release.bytes)have=0;
    await checkSpace(release.bytes-have,release);
    let reply;
    try{
      reply=source?new Response(source):await fetch(release.url,{signal,credentials:'omit',referrerPolicy:'no-referrer',cache:'no-store',
        headers:have?{Range:'bytes='+have+'-'}:{}});
    }catch(error){throw signal.aborted?error:networkError();}
    if(!reply.ok || !reply.body)throw Error('The model download isn\'t available right now ('+reply.status+'). Try again later, or choose a copy of the file on this device.');
    // A server that ignores Range sends the whole file again.
    if(have && reply.status!==206)have=0;
    let writer,reader=reply.body.getReader();
    let received=have,closed=false,lastNotice=-Infinity,keep=true;
    try{
      writer=await handle.createWritable({keepExistingData:have>0});
      if(have)await writer.seek(have);else await writer.truncate(0);
      while(true){
        signal.throwIfAborted();
        let chunk;
        try{chunk=await reader.read();}catch(error){throw signal.aborted?error:networkError();}
        const {value,done}=chunk;if(done)break;
        received+=value.byteLength;
        if(received>release.bytes){keep=false;throw Error('The download was longer than the model should be. Press Download to try again.');}
        await writer.write(value);
        if(performance.now()-lastNotice>100){lastNotice=performance.now();onProgress('Downloading',received,release.bytes);}
      }
      if(received!==release.bytes)throw networkError();
      await writer.close();closed=true;
      const file=await handle.getFile();onProgress('Verifying',0,file.size);
      if(await verifyFile(file,signal,onProgress)!==release.sha256){
        keep=false;throw Error('The downloaded file doesn\'t match Whittle 9B, so it was deleted. Press Download to try again.');
      }
      const receipt=await (await dir.getFileHandle(release.sha256+'.json',{create:true})).createWritable();
      await receipt.write(JSON.stringify({sha256:release.sha256,size:file.size,modified:file.lastModified}));await receipt.close();
      return new File([file],release.name,{lastModified:file.lastModified});
    }catch(error){
      await reader.cancel().catch(()=>{});
      // Keep what arrived so the next download resumes; drop it only if it's wrong.
      if(writer && !closed)await (keep?writer.close():writer.abort()).catch(()=>{});
      if(!keep)await dir.removeEntry(release.sha256).catch(()=>{});
      throw error?.name==='QuotaExceededError'?spaceError(release):error;
    }finally{reader.releaseLock();}
  }
  return navigator.locks? navigator.locks.request('whittle-'+release.sha256,{signal},transfer):transfer();
}

// Keep the OPFS file alive while a worker may still read embedding rows from it.
export async function holdSavedModel(releaseInfo=releaseCheckpoint){
  if(!navigator.locks)return ()=>{};
  let release;
  const finished=new Promise(resolve=>{release=resolve;});
  await new Promise((resolve,reject)=>{
    navigator.locks.request(releaseInfo.sha256+'-readers',{mode:'shared'},()=>{resolve();return finished;}).catch(reject);
  });
  return release;
}

export async function removeSavedModel(release=releaseCheckpoint){
  async function remove(){
    const dir=await cacheDir(release);
    for(const name of [release.sha256+'.json',release.sha256]){
      try{await dir.removeEntry(name);}catch(e){if(e.name!=='NotFoundError')throw e;}
    }
  }
  if(!navigator.locks)return remove();
  return navigator.locks.request(release.sha256+'-readers',{ifAvailable:true},lock=>{
    if(!lock)throw Error('This file is in use in another operation. Close it and try again.');
    return navigator.locks.request('whittle-'+release.sha256,remove);
  });
}
