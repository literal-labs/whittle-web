// Report owned allocations separately. GPU driver overhead and physical footprint
// are unavailable from ordinary WebGPU and must not be inferred from these bytes.
export function ownedMemory(model,session){
  const {memory,projections,kernels,batched}=model;
  const gpuExtra=(kernels?.buffers.reduce((n,b)=>n+b.size,0)??0)+(kernels?.readback.size??0)+
    (batched?batched.activation.size+batched.sums.size+batched.readback.size:0)+
    (session?.buffers?.reduce((n,b)=>n+b.size,0)??0)+(model.promptSizes??[model.promptBatch]).reduce((n,b)=>n+(b?.shapes.size??0)*16,0);
  let cpuSession=session?.wasm?.buffer.byteLength??0;
  for(const layer of session?.layers??[]){
    cpuSession+=(layer.state?.byteLength??0)+(layer.history?.byteLength??0);
    for(const cache of [layer.keys,layer.values]) if(cache) for(const v of cache)cpuSession+=v.byteLength;
  }
  const fp=model.nativeMath;
  const nativeMathTableBytes=fp?fp.expData.offsets.byteLength+fp.expData.entries.byteLength+
    fp.logData.offsets.byteLength+fp.logData.entries.byteLength+fp.siluTable.byteLength+fp.sigmoidTable.byteLength:0;
  return {...memory,nativeMathTableBytes,embeddingCacheBytes:(model.embeddingCache?.size??0)*model.config.n_embd*4,
    gpuOwnedBytes:memory.gpuWeightBytes+memory.gpuScratchBytes+gpuExtra,
    workerSessionAndCodecBytes:cpuSession+(batched?.codec?.memory.byteLength??0),
    physicalFootprintBytes:null};
}
