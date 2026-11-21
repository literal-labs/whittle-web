import {orderedGateDot} from '../kernels/signed-sum.mjs';

const declarations=`
@group(0) @binding(0) var<storage,read> h:array<f32>;
@group(0) @binding(1) var<storage,read> wa:array<f32>;
@group(0) @binding(2) var<storage,read> wb:array<f32>;
@group(0) @binding(3) var<storage,read_write> out:array<f32>;`;
const serial=declarations+`
var<workgroup> temp:array<f32,4096>;
@compute @workgroup_size(128) fn main(@builtin(local_invocation_index) lane:u32,@builtin(workgroup_id) g:vec3u){
 for(var k=0u;k<2u;k++){
   for(var i=lane;i<4096u;i+=128u){
     if(k==0u){temp[i]=h[g.y*4096u+i]*wa[g.x*4096u+i];}
     else{temp[i]=h[g.y*4096u+i]*wb[g.x*4096u+i];}}
   workgroupBarrier();
   if(lane==0u){var sum=0f;for(var i=0u;i<4096u;i++){sum+=temp[i];}out[g.y*64u+k*32u+g.x]=sum;}
   workgroupBarrier();
 }
}`;
const scan='enable subgroups;\n'+declarations+orderedGateDot+`
@compute @workgroup_size(256) fn main(@builtin(local_invocation_index) lane:u32,@builtin(workgroup_id) g:vec3u,
 @builtin(subgroup_id) sg:u32,@builtin(subgroup_invocation_id) sl:u32){
 let a=orderedGateDot(g.y*4096u,g.x,false,lane,sg,sl);
 let b=orderedGateDot(g.y*4096u,g.x,true,lane,sg,sl);
 if(lane==0u){out[g.y*64u+g.x]=a;out[g.y*64u+32u+g.x]=b;}
}`;

export async function gateSweep(model){
 const device=model.device,storage=GPUBufferUsage.STORAGE,buffers=[];
 function buffer(size,usage,data){
   const b=device.createBuffer({size,usage,mappedAtCreation:!!data});buffers.push(b);
   if(data){new Float32Array(b.getMappedRange()).set(data);b.unmap();}return b;
 }
 const query=device.createQuerySet({type:'timestamp',count:2});
 try{
   const resolve=buffer(16,GPUBufferUsage.QUERY_RESOLVE|GPUBufferUsage.COPY_SRC);
   const timestamp=buffer(16,GPUBufferUsage.MAP_READ|GPUBufferUsage.COPY_DST);
   const pipes=await Promise.all([serial,scan].map(code=>device.createComputePipelineAsync({
     layout:'auto',compute:{module:device.createShaderModule({code}),entryPoint:'main'}})));
   const cases=[];
   const inputs=Float32Array.from({length:64*4096},(_,i)=>Math.sin((i%4096)*.063+i*.0041)*Math.cos(i*.17)*Math.pow(2,(i%19)-9));
   const input=buffer(inputs.byteLength,storage,inputs);
   const out=buffer(64*64*4,storage|GPUBufferUsage.COPY_SRC),read=buffer(out.size,GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ);
   const layers=model.config.layer_types.flatMap((kind,i)=>kind==='linear_attention'?[i]:[]).slice(0,8);
   const groups=layers.map(i=>{
     const weights=['a','b'].map(k=>model.floats.get('blk.'+i+'.la_in_'+k+'.weight'));
     const gpu=weights.map(w=>buffer(w.byteLength,storage,w));
     return {weights,bind:pipes.map(p=>device.createBindGroup({layout:p.getBindGroupLayout(0),entries:
       [input,...gpu,out].map((buffer,binding)=>({binding,resource:{buffer}}))}))};
   });
   for(const batch of [1,4,16,64]){
     const samples=[[],[]];let equal=0;
     for(const group of groups){
       const expected=new Float32Array(batch*64);
       for(let row=0;row<batch;row++)for(let side=0;side<2;side++)for(let head=0;head<32;head++){
         let sum=0;const w=group.weights[side];for(let j=0;j<4096;j++)
           sum=Math.fround(sum+Math.fround(inputs[row*4096+j]*w[head*4096+j]));
         expected[row*64+side*32+head]=sum;
       }
       for(const [v,pipe] of pipes.entries()){
         const cmd=device.createCommandEncoder(),pass=cmd.beginComputePass();
         pass.setPipeline(pipe);pass.setBindGroup(0,group.bind[v]);pass.dispatchWorkgroups(32,batch);pass.end();
         cmd.copyBufferToBuffer(out,0,read,0,expected.byteLength);device.queue.submit([cmd.finish()]);await read.mapAsync(GPUMapMode.READ);
         const bits=new Uint32Array(read.getMappedRange(),0,expected.length),want=new Uint32Array(expected.buffer);
         const mismatch=bits.findIndex((x,i)=>x!==want[i]);read.unmap();
         if(mismatch!==-1)throw Error('Ordered gate '+v+' differed at '+mismatch+' for '+batch+' rows');
       }
       equal+=expected.length;
     }
     for(let round=0;round<4;round++)for(let i=0;i<2;i++){
       const v=(i+round)%2,cmd=device.createCommandEncoder();
       const pass=cmd.beginComputePass({timestampWrites:{querySet:query,beginningOfPassWriteIndex:0,endOfPassWriteIndex:1}});
       pass.setPipeline(pipes[v]);for(const group of groups){pass.setBindGroup(0,group.bind[v]);pass.dispatchWorkgroups(32,batch);}
       pass.end();cmd.resolveQuerySet(query,0,2,resolve,0);cmd.copyBufferToBuffer(resolve,0,timestamp,0,16);
       device.queue.submit([cmd.finish()]);await timestamp.mapAsync(GPUMapMode.READ);
       const t=new BigUint64Array(timestamp.getMappedRange());samples[v].push(Number(t[1]-t[0])/1e6);timestamp.unmap();
     }
     cases.push({field:'gate reductions',batch,correctOutputs:equal,serialGpuMs:samples[0],scanGpuMs:samples[1]});
   }
   return cases;
 }finally{for(const b of buffers)b.destroy();query.destroy();}
}
