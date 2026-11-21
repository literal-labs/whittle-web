export const acceleratedEngine='resident-mtp-rms-kv-confidence';

export function fixedSubgroups(adapter){
  return adapter.features.has('subgroups') && adapter.info?.subgroupMinSize===32 && adapter.info?.subgroupMaxSize===32;
}

export function autoSubgroups(adapter,ropeTheta){
  return fixedSubgroups(adapter) && adapter.info.vendor==='apple' && ropeTheta===10000000;
}

export function autoEngine(subgroups,draft){
  return draft?acceleratedEngine:subgroups?'resident-lookahead':'reference';
}

export async function requestGPU(){
  if(typeof Float16Array!=='function')throw Error('This browser needs Float16Array support. Try a recent browser.');
  if(!navigator.gpu)throw Error('WebGPU is unavailable. Open Whittle on localhost or HTTPS in a WebGPU browser.');
  const adapter=await navigator.gpu.requestAdapter({powerPreference:'high-performance'});
  if(!adapter)throw Error('No WebGPU adapter is available. Check browser hardware acceleration.');
  return adapter;
}

export async function inspectDevice(){
  const adapter=await requestGPU();
  const info=adapter.info??{};
  const subgroups=autoSubgroups(adapter,10000000);
  return {adapter:[info.vendor,info.architecture,info.description].filter(Boolean).join(' · ')||'Name withheld by browser',
    expected:autoEngine(subgroups,subgroups),software:info.isFallbackAdapter===true,
    lanes:adapter.features.has('subgroups')&&info.subgroupMinSize?info.subgroupMinSize+'–'+info.subgroupMaxSize:'Unavailable'};
}
