import {ballotPack} from './ballot-pack.mjs';
import {subgroupDot} from './quant-dot.mjs';
import {shader as integerDot} from '../src/runtime/projection.mjs';
import {orderedSum,subgroupOrderedSum} from './ordered-sum.mjs';
import {precision} from './precision.mjs';
// Shared GPU-resident operations. Keep encoded activations and intermediate sums on-device.
const rounding = `
fn bf(x:f32)->f32 {
  let bits=bitcast<u32>(x);
  return bitcast<f32>((bits + 0x7fffu + ((bits>>16u)&1u)) & 0xffff0000u);
}`;
const activation = precision+rounding+`
@group(0) @binding(0) var<storage,read> x:array<f32>;
@group(0) @binding(1) var<storage,read> signs:array<f32>;
@group(0) @binding(2) var<storage,read_write> rotated:array<f32>;
@group(0) @binding(3) var<storage,read_write> unit:array<f32>;
@group(0) @binding(4) var<storage,read_write> bits:array<u32>;
var<workgroup> tile:array<f32,512>;
@compute @workgroup_size(256)
fn rotate(@builtin(workgroup_id) g:vec3u,@builtin(local_invocation_index) lane:u32){
  let off=g.x*512u;
  tile[lane]=bf(x[off+lane])*signs[lane];
  tile[lane+256u]=bf(x[off+lane+256u])*signs[lane+256u];
  workgroupBarrier();
  for(var half=1u;half<512u;half*=2u){
    let a=(lane/half)*2u*half+(lane%half);
    let left=tile[a];let right=tile[a+half];
    tile[a]=left+right;tile[a+half]=left-right;
    workgroupBarrier();
  }
  rotated[off+lane]=bf(tile[lane]*signs[512]);
  rotated[off+lane+256u]=bf(tile[lane+256u]*signs[512]);
}
@compute @workgroup_size(1)
fn scale(){
  var s=0f;
  for(var i=0u;i<arrayLength(&rotated);i++){let r=rotated[i];s+=r*r;}
  unit[0]=select(divide(6f*root(divide(s,f32(arrayLength(&rotated)))),127f),1f,s==0f);
}
@compute @workgroup_size(64)
fn pack(@builtin(global_invocation_id) gid:vec3u){
  let chunk=gid.x;
  if(chunk*32u>=arrayLength(&rotated)){return;}
  var result:array<u32,8>;
  for(var j=0u;j<32u;j++){
    let v=divide(rotated[chunk*32u+j],unit[0]);let a=abs(v);
    let base=floor(a);let frac=a-base;
    let q=min(127u,u32(base)+select(0u,1u,frac>0.5f || (frac==0.5f && (u32(base)&1u)==1u)));
    let bit=1u<<j;
    if(v<0f){result[0]|=bit;}
    for(var b=0u;b<7u;b++){if((q&(1u<<b))!=0u){result[b+1u]|=bit;}}
  }
  for(var b=0u;b<8u;b++){bits[chunk*8u+b]=result[b];}
}`;
export const unpack = rounding+`
@group(0) @binding(0) var<storage,read> dots:array<i32>;
@group(0) @binding(1) var<storage,read> scalars:array<f32>;
@group(0) @binding(2) var<storage,read> unit:array<f32>;
@group(0) @binding(3) var<storage,read_write> output:array<f32>;
@compute @workgroup_size(128)
fn dequant(@builtin(global_invocation_id) gid:vec3u){
  let i=gid.x;if(i<arrayLength(&scalars)){output[i]=bf((f32(dots[i])*unit[0])*scalars[i]);}
}`;
export const gate = `
@group(0) @binding(0) var<storage,read_write> a:array<f32>;
@group(0) @binding(1) var<storage,read> b:array<f32>;
@group(0) @binding(2) var<storage,read> silu:array<f32>;
@compute @workgroup_size(128)
fn gateUp(@builtin(global_invocation_id) gid:vec3u){
  let i=gid.x;if(i<arrayLength(&a)){let x=a[i];a[i]=silu[bitcast<u32>(x)>>16u]*b[i];}
}`;

export function activationCode(fastSum,subgroupRms=false) {
    let encoder=activation;
    if(fastSum){
      const start=encoder.indexOf('@compute @workgroup_size(1)\nfn scale');
      const end=encoder.indexOf('@compute @workgroup_size(64)',start);
      const scan=subgroupRms?subgroupOrderedSum:orderedSum;
      encoder=encoder.slice(0,start)+scan('rotated','arrayLength(&rotated)')+
        `@compute @workgroup_size(256) fn scale(@builtin(local_invocation_index) lane:u32${subgroupRms?',@builtin(subgroup_id) sg:u32,@builtin(subgroup_invocation_id) sl:u32':''}){
          let s=sumSquares(lane${subgroupRms?',sg,sl':''});if(lane==0u){unit[0]=select(divide(6f*root(divide(s,f32(arrayLength(&rotated)))),127f),1f,s==0f);}
        }\n`+encoder.slice(end);
    }
    return encoder;
}

// Write the BF16-scaled dot directly into its consumer's input buffer.
export function fusedDot(source,batched) {
  const binding=batched?5:4;
  const index=batched?'group.y*shape.stride+shape.rowOffset+row':'row';
  const channel=batched?'shape.rowOffset+row':'row';
  return rounding+source
    .replace('sums: array<i32>', 'sums: array<f32>')
    .replace('var<workgroup> partial:',`@group(0) @binding(${binding}) var<storage,read> units:array<f32>;
      @group(0) @binding(${binding+1}) var<storage,read> scales:array<f32>;
      var<workgroup> partial:`)
    .replace('sums['+index+'] = partial[slot]', 'sums['+index+'] = bf((f32(partial[slot])*units['+
      (batched?'group.y':'0')+'])*scales['+channel+'])');
}

export class DeviceKernels {
  static async create(model) {
    const k=new DeviceKernels(model);
    const encoder=(model.subgroupRms?'enable subgroups;\n':'')+activationCode(model.fastSum,model.subgroupRms);
    const fused=model.fused?[[fusedDot(integerDot,false),['main']]]:[];
    await Promise.all([...fused,[encoder,['rotate','scale','pack']],[unpack,['dequant']],[gate,['gateUp']]].map(
      async ([code,entries])=>{
        const module=k.device.createShaderModule({code});
        await Promise.all(entries.map(async entryPoint=>{
          k.pipelines[entryPoint]=await k.device.createComputePipelineAsync({layout:'auto',compute:{module,entryPoint}});
        }));
      }));
    if(model.tiled){
      const module=k.device.createShaderModule({code:ballotPack(0,model.signedBatch),label:'activation bit ballots'});
      k.pipelines.ballot=await k.device.createComputePipelineAsync({layout:'auto',compute:{module,entryPoint:'main'}});
    }
    if(model.subgroup){
      const module=k.device.createShaderModule({code:subgroupDot({rows:2,twosComplement:model.signedBatch}),label:'32-lane integer projection'});
      k.pipelines.subgroup=await k.device.createComputePipelineAsync({layout:'auto',compute:{module,entryPoint:'main'}});
    }
    return k;
  }
  constructor(model){
    this.model=model;this.device=model.device;
    this.proj=model.projections;
    this.pipelines={};
    this.buffers=[];
    this.bindings=new Map();
    this.scaleBuffers=new Map();
    const c=model.config;
    this.input=this.buffer('ffn input',c.n_embd);
    this.a=this.buffer('ffn gate',c.n_ff);this.b=this.buffer('ffn up',c.n_ff);
    this.output=this.buffer('ffn output',c.n_embd);
    this.rotated=new Map([c.n_embd,c.n_ff,...(model.mtp?[8192]:[])].map(width=>[width,this.buffer('rotated '+width,width)]));
    this.unit=this.buffer('activation scale',1);
    const signs=new Float32Array(513);
    signs.set(model.floats.get('rot.signs'));signs[512]=model.floats.get('rot.scale')[0];
    this.signs=this.upload('rotation',signs);
    const scratch=new Uint32Array(1),value=new Float32Array(scratch.buffer);
    const silu=Float32Array.from({length:65536},(_,bits)=>{
      scratch[0]=bits<<16;const x=value[0];
      return Math.fround(x/Math.fround(1+Math.fround(Math.exp(-x))));
    });
    this.silu=this.upload('BF16 SiLU',model.nativeMath?.siluTable??silu);
    if(model.nativeMath){
      const {expData,logData}=model.nativeMath;
      const prefix=2*65537,logStart=prefix+expData.entries.length;
      const words=new Uint32Array(logStart+logData.entries.length);
      words.set(expData.offsets.map(i=>prefix+i)); words.set(logData.offsets.map(i=>logStart+i),65537);
      words.set(expData.entries,prefix);words.set(logData.entries,logStart);
      this.corrections=this.upload('Native FP32 corrections',words);
    }
    this.readback=this.device.createBuffer({size:c.n_embd*4,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ});
  }
  buffer(label,length,extraUsage=0) {
    const b=this.device.createBuffer({label,size:length*4,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST|GPUBufferUsage.COPY_SRC|extraUsage});
    this.buffers.push(b);return b;
  }
  upload(label,data) {
    const b=this.buffer(label,data.length);
    this.device.queue.writeBuffer(b,0,data);
    return b;
  }
  dispatch(pass,key,entry,resources,groups) {
    const pipeline=this.pipelines[entry];
    let bind=this.bindings.get(key);
    if(!bind) {
      bind=this.device.createBindGroup({layout:pipeline.getBindGroupLayout(0),
        entries:resources.map(([binding,buffer])=>({binding,resource:{buffer}}))});
      this.bindings.set(key,bind);
    }
    pass.setPipeline(pipeline);pass.setBindGroup(0,bind);pass.dispatchWorkgroups(groups);
  }
  encode(pass,key,input){
    const width=input.size/4,r=this.rotated.get(width);
    this.dispatch(pass,key+' rotate','rotate',[[0,input],[1,this.signs],[2,r]],width/512);
    this.dispatch(pass,key+' scale','scale',[[2,r],[3,this.unit]],1);
    this.dispatch(pass,key+' pack',this.model.tiled?'ballot':'pack',[[2,r],[3,this.unit],[4,this.proj.activation]],Math.ceil(width/(this.model.tiled?128:2048)));
  }
  project(pass,name,destination){
    const w=this.proj.weights.get(name);
    let scales=this.scaleBuffers.get(name);
    if(!scales){scales=this.upload(name+' scales',w.scale);this.scaleBuffers.set(name,scales);}
    if(this.pipelines.subgroup && (this.model.signedBatch || w.scale.length<=65536)){
      const pipe=this.pipelines.subgroup;pass.setPipeline(pipe);
      for(const chunk of w.chunks){
        const key='subgroup '+name+' '+chunk.row;
        let bind=this.bindings.get(key);
        if(!bind){
          const shape=this.model.promptBatch.shape(name,chunk,w);
          const resources=[this.proj.activation,chunk.pn,chunk.lv,destination,shape,this.unit,scales];
          bind=this.device.createBindGroup({layout:pipe.getBindGroupLayout(0),entries:resources.map((buffer,binding)=>({binding,resource:{buffer}}))});
          this.bindings.set(key,bind);
        }
        pass.setBindGroup(0,bind);pass.dispatchWorkgroups(Math.ceil(chunk.count/8));
      }
      return;
    }
    if(this.pipelines.main){
      const pipe=this.pipelines.main;pass.setPipeline(pipe);
      for(const chunk of w.chunks){
        const key='fused '+name+' '+chunk.row;
        let bind=this.bindings.get(key);
        if(!bind){
          const slice=buffer=>({buffer,offset:chunk.row*4,size:chunk.count*4});
          const parts=[{buffer:this.proj.activation,size:w.width},{buffer:chunk.pn},{buffer:chunk.lv},slice(destination),{buffer:this.unit},slice(scales)];
          bind=this.device.createBindGroup({layout:pipe.getBindGroupLayout(0),entries:parts.map((resource,binding)=>({binding,resource}))});
          this.bindings.set(key,bind);
        }
        pass.setBindGroup(0,bind);pass.dispatchWorkgroups(Math.ceil(chunk.count/8));
      }
      return;
    }
    pass.setPipeline(this.proj.pipeline);
    for(const chunk of w.chunks){
      pass.setBindGroup(0,chunk.bind);pass.dispatchWorkgroups(Math.ceil(chunk.count/8));
    }
    this.dispatch(pass,name+' to '+destination.label,'dequant',[[0,this.proj.sums],[1,scales],[2,this.unit],[3,destination]],Math.ceil(w.scale.length/128));
  }
  feedForward(pass,prefix,input){
    this.encode(pass,'ffn h '+input.label,input);
    this.project(pass,prefix+'ffn_gate',this.a);
    this.project(pass,prefix+'ffn_up',this.b);
    this.dispatch(pass,'ffn multiply','gateUp',[[0,this.a],[1,this.b],[2,this.silu]],Math.ceil(this.a.size/512));
    this.encode(pass,'ffn wide',this.a);
    this.project(pass,prefix+'ffn_down',this.output);
  }
  async ffn(prefix,h){
    this.device.queue.writeBuffer(this.input,0,h);
    const cmd=this.device.createCommandEncoder(), pass=cmd.beginComputePass();
    this.feedForward(pass,prefix,this.input);
    pass.end();
    cmd.copyBufferToBuffer(this.output,0,this.readback,0,h.byteLength);
    this.device.queue.submit([cmd.finish()]);
    await this.readback.mapAsync(GPUMapMode.READ);
    try{return new Float32Array(this.readback.getMappedRange()).slice();}finally{this.readback.unmap();}
  }
}
