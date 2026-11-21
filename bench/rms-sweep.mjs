import {orderedSum,subgroupOrderedSum} from '../kernels/ordered-sum.mjs';
import {separateMultiplyAdd} from '../kernels/precision.mjs';

export async function rmsSweep(device) {
  const results=[],buffers=[],query=device.createQuerySet({type:'timestamp',count:2});
  function buffer(size,usage,data) {
    const b=device.createBuffer({size,usage,mappedAtCreation:!!data});buffers.push(b);
    if(data){new Float32Array(b.getMappedRange()).set(data);b.unmap();}
    return b;
  }
  try {
    const resolve=buffer(16,GPUBufferUsage.QUERY_RESOLVE|GPUBufferUsage.COPY_SRC);
    const clock=buffer(16,GPUBufferUsage.MAP_READ|GPUBufferUsage.COPY_DST);
    const output=buffer(256*4,GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_SRC);
    const read=buffer(output.size,GPUBufferUsage.MAP_READ|GPUBufferUsage.COPY_DST);
    for(const width of [4096,12288]){
      const values=new Float32Array(width*256),expected=new Float32Array(256);
      let state=30371;
      for(let row=0;row<256;row++){
        let sum=0;
        for(let j=0;j<width;j++){
          state=(Math.imul(state,1664525)+1013904223)>>>0;
          const stress=row>=64;
          const exponent=!stress?0:row%7===0?(j%137===0?10:-8):row%5===0?Math.floor(j*14/width):row%4===0?(state%31)-15:0;
          const v=values[row*width+j]=stress && row%19===0?0:Math.fround((state/2147483648-1)*2**exponent);
          sum=Math.fround(sum+Math.fround(v*v));
        }
        expected[row]=sum;
      }
      const input=buffer(values.byteLength,GPUBufferUsage.STORAGE,values);
      const variants=[];
      for(const subgroup of [false,true]){
        const source=(subgroup?subgroupOrderedSum:orderedSum)('input',width+'u')
          .replaceAll('input[j]','input[base+j]').replaceAll('=fma(v,v,','=separateMadd(v,v,');
        const code=(subgroup?'enable subgroups;\n':'')+separateMultiplyAdd+
          '@group(0) @binding(0) var<storage,read> input:array<f32>;\n'+
          '@group(0) @binding(1) var<storage,read_write> output:array<f32>;\nvar<private> base:u32;\n'+source+
          '@compute @workgroup_size(256) fn main(@builtin(workgroup_id) g:vec3u,@builtin(local_invocation_index) lane:u32'+
          (subgroup?',@builtin(subgroup_id) sg:u32,@builtin(subgroup_invocation_id) sl:u32':'')+'){base=g.x*'+width+
          'u;let value=sumSquares(lane'+(subgroup?',sg,sl':'')+');if(lane==0u){output[g.x]=value;}}';
        const pipe=await device.createComputePipelineAsync({layout:'auto',compute:{module:device.createShaderModule({code}),entryPoint:'main'}});
        const group=device.createBindGroup({layout:pipe.getBindGroupLayout(0),entries:
          [input,output].map((buffer,binding)=>({binding,resource:{buffer}}))});
        const cmd=device.createCommandEncoder(),pass=cmd.beginComputePass();pass.setPipeline(pipe);pass.setBindGroup(0,group);
        pass.dispatchWorkgroups(256);pass.end();cmd.copyBufferToBuffer(output,0,read,0,read.size);device.queue.submit([cmd.finish()]);
        await read.mapAsync(GPUMapMode.READ);
        const actual=new Uint32Array(read.getMappedRange()),wanted=new Uint32Array(expected.buffer);
        const mismatch=actual.findIndex((v,i)=>v!==wanted[i]);read.unmap();
        if(mismatch>=0)throw Error('Ordered square mismatch at width '+width+' row '+mismatch+' subgroup '+subgroup);
        variants.push({pipe,group});
      }
      for(const batch of [1,4,16,64]){
        const gpuMs=[[],[]],repeats=64;
        for(let round=0;round<5;round++)for(let turn=0;turn<2;turn++){
          const which=(round+turn)%2,{pipe,group}=variants[which],cmd=device.createCommandEncoder();
          const pass=cmd.beginComputePass({timestampWrites:{querySet:query,beginningOfPassWriteIndex:0,endOfPassWriteIndex:1}});
          pass.setPipeline(pipe);pass.setBindGroup(0,group);
          for(let i=0;i<repeats;i++)pass.dispatchWorkgroups(batch);
          pass.end();cmd.resolveQuerySet(query,0,2,resolve,0);cmd.copyBufferToBuffer(resolve,0,clock,0,16);
          device.queue.submit([cmd.finish()]);await clock.mapAsync(GPUMapMode.READ);
          const times=new BigUint64Array(clock.getMappedRange());gpuMs[which].push(Number(times[1]-times[0])/1e6);clock.unmap();
        }
        results.push({width,batch,repeats,correctRows:256,workgroupGpuMs:gpuMs[0],subgroupGpuMs:gpuMs[1]});
      }
      input.destroy();
    }
    return results;
  }finally{for(const b of buffers)b.destroy();query.destroy();}
}
