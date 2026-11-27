import {inspectDevice} from '../runtime/device.mjs';
import {releaseCheckpoint,removeSavedModel} from '../runtime/checkpoint.mjs';
import {hostConfig} from '../runtime/host-config.mjs';
const el=id=>document.getElementById(id);
// The engine's id, in words: what the device check expects to run.
const runtimes={
  'resident-mtp-rms-kv-confidence':'Fastest: the whole model on the GPU, drafting several words at once',
  'resident-lookahead':'Fast: the whole model on the GPU',
  reference:'Compatible: slower, for GPUs without subgroup support',
};
const runtimeName=id=>runtimes[id]??id;
export function installLocalSetup(refresh){
  let cacheReady=false,saved=false,storageError='',deleting=false;
  function show(){
    const note=storageError||(cacheReady?(saved?'App and model saved · ready to reopen offline.':'App saved for offline use. Download the model or keep its file.'):'');
    el('offline-status').textContent=note;
    el('offline-status').dataset.appSaved=String(cacheReady);el('offline-status').dataset.modelSaved=String(saved);
    el('debug-offline').textContent=(note||'Preparing offline access…')+(saved?' Choose Change model to manage the saved Whittle 9B file.':'');
    el('remove-model').hidden=!saved;
    el('remove-model').disabled=deleting;
  }
  el('remove-model').onclick=async()=>{
    deleting=true;storageError='';show();
    try{await removeSavedModel();await refresh();}
    catch(error){storageError=error.message;}
    finally{deleting=false;show();}
  };
  const dlg=el('device-dialog');
  let check=0;
  el('device-check').onclick=async()=>{
    const current=++check;
    dlg.showModal();el('device-facts').replaceChildren();el('device-result').textContent='Checking this browser…';
    const row=(key,value)=>{
      const term=document.createElement('dt'),description=document.createElement('dd');
      term.textContent=key;description.textContent=value;el('device-facts').append(term,description);
    };
    try{
      const result=await inspectDevice();if(check!==current)return;
      el('device-result').textContent=result.software?'WebGPU reports a software adapter. Generation may be very slow.':'WebGPU is available for local inference.';
      row('Adapter',result.adapter);row('Subgroup lanes',result.lanes);row('Runtime',runtimeName(result.expected));
    }catch(error){if(check!==current)return;el('device-result').textContent=error.message;}
    row('Release download',(releaseCheckpoint.bytes/1e9).toFixed(2)+' GB');
    try{
      const {quota,usage}=await navigator.storage.estimate();
      if(check===current&&Number.isFinite(quota)&&Number.isFinite(usage))row('Browser storage',(Math.max(0,quota-usage)/1e9).toFixed(1)+' GB estimated free');
    }catch{}
  };
  el('device-close').onclick=()=>dlg.close();
  const openDevice=()=>{if(location.hash==='#device'&&!dlg.open)el('device-check').click();};
  window.addEventListener('hashchange',openDevice);openDevice();
  // A hosting page brings its own offline cache (and its own page around the app).
  if(hostConfig.hosted){cacheReady=true;}
  else if('serviceWorker' in navigator){
    navigator.serviceWorker.register('./offline-worker.mjs',{type:'module',updateViaCache:'none'}).then(async reg=>{
      const worker=reg.installing;
      worker?.addEventListener('statechange',()=>{
        if(worker.state==='redundant'&&!reg.active){storageError='Offline setup did not finish. Reopen Whittle online to retry.';show();}
      });
      await navigator.serviceWorker.ready;cacheReady=true;show();
    }).catch(()=>{storageError='Offline app storage unavailable in this browser.';show();});
  }else{storageError='This browser cannot save the app for reopening offline.';show();}
  return value=>{saved=value;show();};
}
