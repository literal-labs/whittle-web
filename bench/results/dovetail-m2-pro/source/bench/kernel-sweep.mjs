import {multiShader} from '../kernels/batch.mjs';
import {subgroupDot} from '../kernels/quant-dot.mjs';
import {expandInt8,int8Gemm} from '../kernels/int8-gemm.mjs';

// Cycle through real weights from multiple layers. Measurements include all
// dispatches for the matrix, while correctness compares every integer output.
export async function sweep(model) {
  const device=model.device;
  if(!device.features.has('subgroups')||!device.features.has('timestamp-query'))throw Error('Sweep requires hardware timestamps and subgroups.');
  const allocated=[];
  function buffer(size,usage,data){
    const b=device.createBuffer({size,usage,mappedAtCreation:!!data});allocated.push(b);
    if(data){new Uint8Array(b.getMappedRange()).set(new Uint8Array(data.buffer,data.byteOffset,data.byteLength));b.unmap();}
    return b;
  }
  const qs=device.createQuerySet({type:'timestamp',count:2});
  const stamp=buffer(16,GPUBufferUsage.QUERY_RESOLVE|GPUBufferUsage.COPY_SRC);
  const stampRead=buffer(16,GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ);
  const cache=new Map(),rows=[];
  async function pipeline(v){
    if(!cache.has(v.name)){
      const code=v.reference?multiShader:v.expanded?int8Gemm(v):subgroupDot({...v,scaleOutput:false});
      const module=device.createShaderModule({code,label:v.name});
      cache.set(v.name,await device.createComputePipelineAsync({layout:'auto',compute:{module,entryPoint:'main'}}));
    }
    return cache.get(v.name);
  }
  try{
    const expand=await device.createComputePipelineAsync({layout:'auto',compute:{module:device.createShaderModule({code:expandInt8}),entryPoint:'main'}});
    for(const [field,indices] of [['ffn_gate',[0,1,2,3,4,5,6,7]],['ffn_down',[0,1,2,3,4,5,6,7]],['output',[]]]){
      const mats=indices.length?indices.map(i=>model.projections.weights.get('blk.'+i+'.'+field)):[model.projections.weights.get(field)];
      const ws=mats.flatMap(m=>m.chunks),width=mats[0].width,channels=mats[0].scale.length;
      const bytes=ws.reduce((n,c)=>n+c.pn.size+c.lv.size,0);
      for(const batch of field==='output'?[1]:[1,16]){
        const planes=new Uint32Array(batch*width/4),packed=new Uint32Array(planes.length),signed=new Uint32Array(planes.length);
        let state=5341;
        for(let i=0;i<batch*width;i++){
          state=(Math.imul(1664525,state)+1013904223)>>>0;const q=(state>>>16)%255-127;
          packed[i>>2]|=(q&255)<<((i&3)*8);const base=(i>>5)*8,mask=1<<(i&31);
          if(q<0)planes[base]|=mask;
          for(let bit=0;bit<7;bit++)if(Math.abs(q)&(1<<bit))planes[base+bit+1]|=mask;
          for(let bit=0;bit<8;bit++)if(q&(1<<bit))signed[base+bit]|=mask;
        }
        const acts=[planes,packed,signed].map(data=>buffer(data.byteLength,GPUBufferUsage.STORAGE,data));
        const output=buffer(batch*channels*4,GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_SRC);
        const read=buffer(output.size,GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ);
        const shape=ws.map(c=>buffer(16,GPUBufferUsage.UNIFORM,new Uint32Array([width/32,c.count,c.row,channels])));
        const variants=[{name:'bitplanes-workgroup',rows:2,tokens:1,reference:true}];
        for(const packed of [false,true])for(const r of [1,2,4])for(const m of batch===1?[1]:[2,4,8])
          variants.push({name:(packed?'dp4a':'bitplanes')+'-r'+r+'-m'+m,rows:r,tokens:m,packed});
        if(batch>1)for(const kLanes of [4,8,16])for(const tokens of [4,8])
          variants.push({name:'bitplanes-k'+kLanes+'-m'+tokens,rows:2,tokens,kLanes});
        for(const kLanes of [8,16,32])for(const rows of [2,4])for(const tokens of batch===1?[1]:[4,8])
          variants.push({name:'signed-k'+kLanes+'-r'+rows+'-m'+tokens,rows,tokens,kLanes,twosComplement:true});
        const expanded=[];
        if(batch>1){
          const cmd=device.createCommandEncoder(),pass=cmd.beginComputePass();pass.setPipeline(expand);
          for(const [i,c] of ws.entries()){
            const dest=buffer(c.count*width,GPUBufferUsage.STORAGE);expanded.push(dest);
            const entries=[c.pn,c.lv,dest,shape[i]].map((buffer,binding)=>({binding,resource:{buffer}}));
            pass.setBindGroup(0,device.createBindGroup({layout:expand.getBindGroupLayout(0),entries}));
            pass.dispatchWorkgroups(Math.ceil(width/4096),c.count);
          }
          pass.end();device.queue.submit([cmd.finish()]);await device.queue.onSubmittedWorkDone();
          for(const kLanes of [4,8,16,32])for(const tokens of [4,8])
            variants.push({name:'expanded-i8-k'+kLanes+'-m'+tokens,rows:2,tokens,kLanes,expanded:true,packed:true});
        }
        let expected;
        const cases=[];
        for(const v of variants){
          const p=await pipeline(v);
          const binds=ws.map((c,i)=>device.createBindGroup({layout:p.getBindGroupLayout(0),
            entries:[acts[v.twosComplement?2:Number(!!v.packed)],v.expanded?expanded[i]:c.pn,v.expanded?null:c.lv,output,shape[i]]
              .flatMap((buffer,binding)=>buffer?[{binding,resource:{buffer}}]:[])}));
          const issue=(pass,selected)=>{
            pass.setPipeline(p);
            for(const i of selected){
              pass.setBindGroup(0,binds[i]);pass.dispatchWorkgroups(Math.ceil(ws[i].count/(4*v.rows*(32/(v.kLanes??32)))),batch/v.tokens);
            }
          };
          const cmd=device.createCommandEncoder(),pass=cmd.beginComputePass();
          issue(pass,mats[0].chunks.map((_,i)=>i));pass.end();cmd.copyBufferToBuffer(output,0,read,0,output.size);
          device.queue.submit([cmd.finish()]);await read.mapAsync(GPUMapMode.READ);
          const actual=new Int32Array(read.getMappedRange());
          if(!expected)expected=actual.slice();
          const diff=actual.findIndex((x,i)=>x!==expected[i]);read.unmap();
          if(diff!==-1)throw Error(v.name+' integer dot mismatch at '+diff+' on '+field+'/'+batch);
          const record={field,width,channels,batch,variant:v.name,weightBytes:v.expanded?expanded.reduce((n,b)=>n+b.size,0):bytes,correctOutputs:expected.length,gpuMs:[]};
          rows.push(record);cases.push({issue,record});
        }
        const all=ws.map((_,i)=>i);
        for(let round=0;round<3;round++)for(let which=0;which<cases.length;which++){
          const {issue,record}=cases[(which+(round?7*round:0))%cases.length];
          const cmd=device.createCommandEncoder();
          const pass=cmd.beginComputePass({timestampWrites:{querySet:qs,beginningOfPassWriteIndex:0,endOfPassWriteIndex:1}});
          issue(pass,all);pass.end();cmd.resolveQuerySet(qs,0,2,stamp,0);cmd.copyBufferToBuffer(stamp,0,stampRead,0,16);
          device.queue.submit([cmd.finish()]);await stampRead.mapAsync(GPUMapMode.READ);
          const t=new BigUint64Array(stampRead.getMappedRange());record.gpuMs.push(Number(t[1]-t[0])/1e6);stampRead.unmap();
        }
        for(const b of expanded)b.destroy();
      }
    }
    return rows;
  }finally{qs.destroy();for(const b of allocated)b.destroy();}
}
