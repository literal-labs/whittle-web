import {transcendental} from '../kernels/precision.mjs';

// Keep diagnosis independent of model weights. Use actual adapter execution and
// compare binary32 results against a widened CPU reference.
export async function checkMath(device){
  const n=131072, stride=8, input=new Float32Array(n*4);
  let seed=925641;
  const rand=()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/2**32;};
  for(let i=0;i<n;i++){
    input[4*i]=(rand()*2-1)*(i%2?3:50);input[4*i+1]=rand()*3+.001;
    input[4*i+2]=rand()*.99;input[4*i+3]=rand()*3-1.5;
  }
  const code=transcendental+`
    @group(0) @binding(0) var<storage,read> xs:array<vec4f>;
    @group(0) @binding(1) var<storage,read_write> results:array<f32>;
    @compute @workgroup_size(64) fn main(@builtin(global_invocation_id) id:vec3u){
      let p=xs[id.x];let x=p.x;let j=id.x*8u;
      results[j]=ex(x);results[j+1u]=divide(x,p.y);results[j+2u]=root(p.y);
      results[j+3u]=divide(x,1f+ex(-x));results[j+4u]=logOnePlus(p.z);
      results[j+5u]=fma(x,p.y,p.w);results[j+6u]=(x*p.z)*p.w;
      results[j+7u]=1f/(1f+exp(-x));

    }`;
  const pipe=await device.createComputePipelineAsync({layout:'auto',compute:{module:device.createShaderModule({code}),entryPoint:'main'}});
  const src=device.createBuffer({size:input.byteLength,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.STORAGE});
  const dest=device.createBuffer({size:n*stride*4,usage:GPUBufferUsage.COPY_SRC|GPUBufferUsage.STORAGE});
  const read=device.createBuffer({size:dest.size,usage:GPUBufferUsage.MAP_READ|GPUBufferUsage.COPY_DST});
  try {
    const bind=device.createBindGroup({layout:pipe.getBindGroupLayout(0),entries:[src,dest].map((buffer,binding)=>({binding,resource:{buffer}}))});
    device.queue.writeBuffer(src,0,input);
    const cmd=device.createCommandEncoder(),pass=cmd.beginComputePass();
    pass.setPipeline(pipe);pass.setBindGroup(0,bind);pass.dispatchWorkgroups(n/64);pass.end();
    cmd.copyBufferToBuffer(dest,0,read,0,dest.size);device.queue.submit([cmd.finish()]);
    await read.mapAsync(GPUMapMode.READ);
    const actual=new Float32Array(read.getMappedRange()),f=Math.fround;
    const names=['exp','division','sqrt','silu','log1p','fma','orderedMul','builtinSigmoid'];
    const results=Object.fromEntries(names.map(name=>[name,{mismatches:0,examples:[]}]));
    for(let i=0;i<n;i++){
      const [x,y,z,w]=input.subarray(4*i,4*i+4);
      const expected=[Math.exp(x),x/y,Math.sqrt(y),x/f(1+f(Math.exp(-x))),Math.log1p(z),
        x*y+w,f(x*z)*w,1/f(1+f(Math.exp(-x)))];
      for(let k=0;k<stride;k++){
        const a=actual[i*stride+k],b=f(expected[k]);
        if(a!==b){
          const r=results[names[k]];r.mismatches++;
          if(r.examples.length<2)r.examples.push({x,y,z,w,actual:a,expected:b});
        }
      }
    }
    return {samples:n,results};
  } finally {src.destroy();dest.destroy();read.destroy();}
}
