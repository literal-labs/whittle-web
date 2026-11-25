import {hostConfig} from './host-config.mjs';
// Put the public release object at this path, or give its CORS-enabled HTTPS location
// as the hosting page's checkpointUrl (host-config.mjs).
export const releaseCheckpoint={
  name:'whittle-9b.whittlebin',url:hostConfig.checkpointUrl??'./checkpoints/whittle-9b.whittlebin',bytes:2470984844,
  sha256:'10983aac71a78452dae9380f161e6a3a9adb54a9d2afc9aece42ede6d2a09331'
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
export async function acquireCheckpoint({signal,onProgress,release=releaseCheckpoint,source}){
  if(!navigator.storage?.getDirectory)throw Error('Browser storage is unavailable. Download the model file and choose it from your device.');
  const dir=await cacheDir(release);
  async function transfer(){
    signal.throwIfAborted();
    const local=await cached(dir,release);
    if(local)return local;
    const reply=source?new Response(source):await fetch(release.url,{signal,credentials:'omit',referrerPolicy:'no-referrer',cache:'no-store'});
    if(!reply.ok || !reply.body)throw Error('Download unavailable. Retry or choose a local file.');
    const handle=await dir.getFileHandle(release.sha256,{create:true});
    const writer=await handle.createWritable(),reader=reply.body.getReader();
    let received=0,closed=false,lastNotice=-Infinity;
    try{
      while(true){
        signal.throwIfAborted();
        const {value,done}=await reader.read();if(done)break;
        received+=value.byteLength;
        if(received>release.bytes)throw Error('The file exceeds the expected size.');
        await writer.write(value);
        if(performance.now()-lastNotice>100){lastNotice=performance.now();onProgress('Downloading',received,release.bytes);}
      }
      if(received!==release.bytes)throw Error('Incomplete file. Please retry.');
      await writer.close();closed=true;
      const file=await handle.getFile();onProgress('Verifying',0,file.size);
      if(await verifyFile(file,signal,onProgress)!==release.sha256)throw Error('The file does not match this edition. Please retry.');
      const receipt=await (await dir.getFileHandle(release.sha256+'.json',{create:true})).createWritable();
      await receipt.write(JSON.stringify({sha256:release.sha256,size:file.size,modified:file.lastModified}));await receipt.close();
      return new File([file],release.name,{lastModified:file.lastModified});
    }catch(error){
      await reader.cancel().catch(()=>{});
      if(!closed)await writer.abort().catch(()=>{});
      await dir.removeEntry(release.sha256).catch(()=>{});
      throw error;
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
