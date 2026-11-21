import {multiShader} from '../kernels/batch.mjs';
import {subgroupDot} from '../kernels/quant-dot.mjs';
import {expandInt8,int8Gemm} from '../kernels/int8-gemm.mjs';
import {packPatterns,buildTable,lookupGemm} from './ternary-lut.mjs';
import {gateSweep} from './gate-sweep.mjs';

// The negative-weight correction is constant across all tokens. Fold it into
// one integer per output channel while converting positive masks to occupancy.
const prepareBias=`enable subgroups;
struct Shape {width:u32,rows:u32,offset:u32,stride:u32};
@group(0) @binding(0) var<storage,read> source:array<vec2u>;
@group(0) @binding(1) var<storage,read> levels:array<u32>;
@group(0) @binding(2) var<storage,read_write> masks:array<vec2u>;
@group(0) @binding(3) var<storage,read_write> biases:array<i32>;
@group(0) @binding(4) var<uniform> shape:Shape;
@compute @workgroup_size(128) fn main(@builtin(workgroup_id) g:vec3u,
 @builtin(subgroup_id) sg:u32,@builtin(subgroup_invocation_id) lane:u32){
 let row=g.x*4u+sg;var sum=0u;
 if(row<shape.rows){
   for(var c=lane;c<shape.width;c+=32u){
     let i=row*shape.width+c;let w=source[i];
     let level=(levels[i>>4u]>>(((i>>2u)&3u)*8u))&255u;
     masks[i]=vec2u(w.x|w.y,w.y);sum+=countOneBits(w.y)*level;
   }
 }
 let total=subgroupAdd(sum);
 if(row<shape.rows && lane==0u){biases[row]=i32(total);}
}`;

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
      const code=v.reference?multiShader:v.lookup?lookupGemm(v.rows,v.tile):v.expanded?int8Gemm(v):subgroupDot({...v,scaleOutput:false});
      const module=device.createShaderModule({code,label:v.name});
      cache.set(v.name,await device.createComputePipelineAsync({layout:'auto',compute:{module,entryPoint:'main'}}));
    }
    return cache.get(v.name);
  }
  try{
    const expand=await device.createComputePipelineAsync({layout:'auto',compute:{module:device.createShaderModule({code:expandInt8}),entryPoint:'main'}});
    const [pack,build,biasPipe]=await Promise.all([packPatterns,buildTable,prepareBias].map(code=>
      device.createComputePipelineAsync({layout:'auto',compute:{module:device.createShaderModule({code}),entryPoint:'main'}})));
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
        const occupancy=[],biases=[];
        const encoder=device.createCommandEncoder(),preparation=encoder.beginComputePass();
        preparation.setPipeline(biasPipe);
        for(const [i,c] of ws.entries()){
          occupancy.push(buffer(c.pn.size,GPUBufferUsage.STORAGE));
          biases.push(buffer(c.count*4,GPUBufferUsage.STORAGE));
          const entries=[c.pn,c.lv,occupancy[i],biases[i],shape[i]].map((buffer,binding)=>({binding,resource:{buffer}}));
          preparation.setBindGroup(0,device.createBindGroup({layout:biasPipe.getBindGroupLayout(0),entries}));
          preparation.dispatchWorkgroups(Math.ceil(c.count/4));
        }
        preparation.end();device.queue.submit([encoder.finish()]);
        for(const kLanes of [8,16,32])for(const n of [2,4]){
          const tokens=Math.min(4,batch);
          variants.push({name:'prebiased-k'+kLanes+'-r'+n+'-m'+tokens,rows:n,tokens,kLanes,twosComplement:true,prebiased:true});
        }
        const expanded=[];
        const patterns=[];let lookup,tableGpuMs;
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
          const convert=device.createCommandEncoder(),packer=convert.beginComputePass();packer.setPipeline(pack);
          for(const [i,c] of ws.entries()){
            const dest=buffer(c.pn.size,GPUBufferUsage.STORAGE);patterns.push(dest);
            const entries=[c.pn,dest,shape[i]].map((buffer,binding)=>({binding,resource:{buffer}}));
            packer.setBindGroup(0,device.createBindGroup({layout:pack.getBindGroupLayout(0),entries}));
            packer.dispatchWorkgroups(Math.ceil(width/2048),c.count);
          }
          packer.end();
          lookup=buffer(batch/4*(width/4)*81*8,GPUBufferUsage.STORAGE);
          const table=convert.beginComputePass({timestampWrites:{querySet:qs,beginningOfPassWriteIndex:0,endOfPassWriteIndex:1}});
          table.setPipeline(build);table.setBindGroup(0,device.createBindGroup({layout:build.getBindGroupLayout(0),
            entries:[acts[1],lookup,shape[0]].map((buffer,binding)=>({binding,resource:{buffer}}))}));
          table.dispatchWorkgroups(Math.ceil(width/4*81/128),batch/4);table.end();
          convert.resolveQuerySet(qs,0,2,stamp,0);convert.copyBufferToBuffer(stamp,0,stampRead,0,16);
          device.queue.submit([convert.finish()]);await stampRead.mapAsync(GPUMapMode.READ);
          const clock=new BigUint64Array(stampRead.getMappedRange());tableGpuMs=Number(clock[1]-clock[0])/1e6;stampRead.unmap();
          for(const tile of [8,16])for(const rows of [1,2,4])
            variants.push({name:'ternary-lookup-k'+tile+'-r'+rows,rows,tokens:4,tile,lookup:true});
        }
        let expected;
        const cases=[];
        for(const v of variants){
          const p=await pipeline(v);
          const binds=ws.map((c,i)=>device.createBindGroup({layout:p.getBindGroupLayout(0),
            entries:[v.lookup?lookup:acts[v.twosComplement?2:Number(!!v.packed)],v.lookup?patterns[i]:v.expanded?expanded[i]:v.prebiased?occupancy[i]:c.pn,v.expanded?null:c.lv,output,shape[i],null,null,v.prebiased?biases[i]:null]
              .flatMap((buffer,binding)=>buffer?[{binding,resource:{buffer}}]:[])}));
          const issue=(pass,selected)=>{
            pass.setPipeline(p);
            for(const i of selected){
              const groupRows=v.lookup?128*v.rows:4*v.rows*(32/(v.kLanes??32));
              pass.setBindGroup(0,binds[i]);pass.dispatchWorkgroups(Math.ceil(ws[i].count/groupRows),batch/v.tokens);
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
          if(v.lookup)Object.assign(record,{tableBytes:lookup.size,tableGpuMs});
          if(v.prebiased)record.weightBytes+=biases.reduce((n,b)=>n+b.size,0);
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
        for(const b of patterns)b.destroy();
        for(const b of [...biases,...occupancy])b.destroy();
        lookup?.destroy();
      }
    }
    rows.push(...await gateSweep(model));
    return rows;
  }finally{qs.destroy();for(const b of allocated)b.destroy();}
}
