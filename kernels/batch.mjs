import {WasmCodec} from './recurrence.mjs';
import {bf16,encodeActivation,shader} from '../src/runtime/projection.mjs';

// Same signed integer dot as the reference. The second dispatch dimension selects
// the prompt row, while several projections share one activation upload/readback.
export const multiShader=shader
  .replace('var<workgroup> partial:',`struct Shape { width:u32, tileRows:u32, rowOffset:u32, stride:u32 };
@group(0) @binding(4) var<uniform> shape:Shape;
var<workgroup> partial:`)
  .replace('arrayLength(&activation) / 8u','shape.width')
  .replaceAll('row < arrayLength(&sums)','row < shape.tileRows')
  .replaceAll('activation[8u*c','activation[(group.y*width+c)*8u')
  .replace('sums[row] = acc','sums[group.y*shape.stride+shape.rowOffset+row] = acc')
  .replace('sums[row] = partial[slot]','sums[group.y*shape.stride+shape.rowOffset+row] = partial[slot]');
const f32=Math.fround;
export class BatchedProjections {
  static async create(model) {
    const self=new BatchedProjections(model);
    const module=self.device.createShaderModule({code:multiShader});
    self.pipeline=await self.device.createComputePipelineAsync({layout:'auto',compute:{module,entryPoint:'main'}});
    return self;
  }
  constructor(model){
    this.model=model;this.device=model.device;this.groups=new Map();
    this.maxBatch=16;
    if(model.useCodec) this.codec=new WasmCodec(model.wasmModule,model.projections.weights,
      model.floats.get('rot.signs'),model.floats.get('rot.scale')[0],model.config.n_ff);
    const c=model.config, d=this.device, plane=model.floats.get('output_plane.rows').length;
    const maxValues=Math.max((c.n_vocab+plane),2*c.n_ff*this.maxBatch);
    this.activation=d.createBuffer({size:c.n_ff*this.maxBatch,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.STORAGE});
    this.sums=d.createBuffer({size:maxValues*4,usage:GPUBufferUsage.COPY_SRC|GPUBufferUsage.STORAGE});
    this.readback=d.createBuffer({size:maxValues*4,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ});
  }
  group(names){
    const key=names.join('|');
    let g=this.groups.get(key);
    if(g)return g;
    const weights=names.map(name=>this.model.projections.weights.get(name));
    const stride=weights.reduce((n,w)=>n+w.scale.length,0), chunks=[];
    let offset=0;
    for(const w of weights){
      for(const c of w.chunks){
        const param=this.device.createBuffer({size:16,usage:GPUBufferUsage.UNIFORM,mappedAtCreation:true});
        new Uint32Array(param.getMappedRange()).set([w.width/32,c.count,offset+c.row,stride]);param.unmap();
        const resources=[this.activation,c.pn,c.lv,this.sums,param];
        const bind=this.device.createBindGroup({layout:this.pipeline.getBindGroupLayout(0),
          entries:resources.map((buffer,binding)=>({binding,resource:{buffer}}))});
        chunks.push({bind,groups:Math.ceil(c.count/8)});
      }
      offset+=w.scale.length;
    }
    g={weights,stride,chunks};this.groups.set(key,g);return g;
  }
  async run(names,rows){
    const {weights,stride,chunks}=this.group(names);
    const {floats,projections}=this.model;
    const profile=projections.profile,start=profile?performance.now():0;
    const width=weights[0].width, n=rows.length, size=n*stride*4;
    if(n>this.maxBatch||size>this.sums.size||rows.some(r=>r.length!==width))throw Error('Invalid batch dimensions');
    const all=new Uint32Array(width/4*n),units=[];
    for(const [i,row] of rows.entries()){
      if(this.codec){
        units.push(this.codec.encode(row,all.subarray(i*width/4,(i+1)*width/4)));
        continue;
      }
      const {planes,scale}=encodeActivation(row,floats.get('rot.signs'),floats.get('rot.scale')[0]);
      units.push(scale);all.set(planes,i*width/4);
    }
    const encoded=profile?performance.now():0;
    this.device.queue.writeBuffer(this.activation,0,all);
    const cmd=this.device.createCommandEncoder();
    const queries=projections.queries;
    const pass=cmd.beginComputePass(queries?{timestampWrites:{querySet:queries,beginningOfPassWriteIndex:0,endOfPassWriteIndex:1}}:{});
    pass.setPipeline(this.pipeline);
    for(const c of chunks){pass.setBindGroup(0,c.bind);pass.dispatchWorkgroups(c.groups,n);}
    pass.end();
    cmd.copyBufferToBuffer(this.sums,0,this.readback,0,size);
    if(queries){cmd.resolveQuerySet(queries,0,2,projections.queryResult,0);cmd.copyBufferToBuffer(projections.queryResult,0,projections.readback,0,16);}
    this.device.queue.submit([cmd.finish()]);
    if(queries)await Promise.all([this.readback.mapAsync(GPUMapMode.READ,0,size),projections.readback.mapAsync(GPUMapMode.READ,0,16)]);
    else await this.readback.mapAsync(GPUMapMode.READ,0,size);
    try {
      const ready=profile?performance.now():0;
      const dots=new Int32Array(this.readback.getMappedRange(0,size));
      let offset=0;
      const out=weights.map((w,wi)=>{
        const count=w.scale.length, result=[];
        for(let i=0;i<n;i++){
          const base=i*stride+offset, unit=units[i];
          if(this.codec){result.push(this.codec.dequant(names[wi],dots.subarray(base,base+count),unit));continue;}
          const row=new Float32Array(count);
          for(let j=0;j<count;j++)row[j]=bf16(f32(f32(dots[base+j])*unit)*w.scale[j]);
          result.push(row);
        }
        offset+=count;return result;
      });
      if(profile){
        const key=names.map(name=>name.replace(/^blk\.\d+\./,'')).join('+');
        const p=profile[key]??={submissions:0,readbacks:0,dispatches:0,uploadBytes:0,downloadBytes:0,
          weightBytes:0,encodeCpuMs:0,submitAndWaitMs:0,scaleCpuMs:0,gpuMs:queries?0:null};
        p.submissions++;p.readbacks++;p.dispatches+=chunks.length;
        p.uploadBytes+=all.byteLength;p.downloadBytes+=size;
        p.weightBytes+=weights.reduce((sum,w)=>sum+w.width*w.scale.length*(1/4+1/128),0);
        p.encodeCpuMs+=encoded-start;p.submitAndWaitMs+=ready-encoded;p.scaleCpuMs+=performance.now()-ready;
        if(queries){const q=new BigUint64Array(projections.readback.getMappedRange(0,16));p.gpuMs+=Number(q[1]-q[0])/1e6;}
      }
      return out;
    } finally {this.readback.unmap();if(queries)projections.readback.unmap();}
  }
}
