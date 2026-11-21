import {coalescedDecay} from './bulk-delta.mjs';
import {createDrafter,mergeDraftLogits,selectDraftId,selectDraftMargin,unpackDraftEmbedding} from './mtp.mjs';
import {decoderShaders} from './decoder-shaders.mjs';

// Record fixed bindings once. Only attention score dispatch sizes vary with position.
class DispatchList {
  operations=[];
  marks=[];
  stages=[];
  stage(name){this.stages.push({end:this.operations.length,name});}
  mark(name,buffer){this.marks.push([this.operations.length,name,buffer]);}
  setPipeline(pipeline){this.pipeline=pipeline;}
  setBindGroup(i,bind){this.bind=bind;}
  dispatchWorkgroups(x,y=1){this.operations.push([this.pipeline,this.bind,x,y]);}
  run(pass,pos,begin=0,end=this.operations.length){
    let prev;
    for(let i=begin;i<end;i++){
      const [pipeline,bind,x,y]=this.operations[i];
      if(prev!==pipeline){pass.setPipeline(pipeline);prev=pipeline;}
      pass.setBindGroup(0,bind);
      pass.dispatchWorkgroups(x===0?Math.ceil((pos+1)/32):x,y);
    }
  }
}

export async function prepareResident(model) {
  const k=model.kernels, c=model.config;
  const shaders=decoderShaders(c.rms_norm_eps,model.fastSum,!!model.nativeMath,model.fused,model);
  if(model.subgroupRms)shaders.norm='enable subgroups;\n'+shaders.norm;
  if(model.tiled)shaders.decay=coalescedDecay(shaders.decay);
  if(model.mtp)Object.assign(shaders,{mergeDraftLogits,selectDraftId,unpackDraftEmbedding});
  if(model.draftConfidence)shaders.selectDraftMargin=selectDraftMargin;
  const entries=Object.entries(shaders);
  await Promise.all(entries.map(async ([name,code])=>{
    const module=k.device.createShaderModule({code,label:name});
    k.pipelines[name]=await k.device.createComputePipelineAsync({label:name,layout:'auto',compute:{module,entryPoint:'main'}});
  }));
  const weights=new Map();
  for(const [name,data] of model.floats){
    if(!name.endsWith('.wscale') && !name.startsWith('rot.')) weights.set(name,k.upload(name,data));
  }
  const scratch={};
  for(const [name,len] of Object.entries({x:4096,mix:8192,z:4096,conv:8192,gates:64,ctx:4096,
    key:1024,value:1024,pos:1,trig:64,logits:c.n_vocab,plane:weights.get('output_plane.rows').size/4,
    ids:Math.ceil(c.n_vocab/1024),token:1})){
    scratch[name]=k.buffer(name,len);
  }
  return {weights,scratch};
}

export class ResidentSession {
  constructor(model,capacity){
    this.model=model;
    this.capacity=Math.min(capacity,model.config.max_seq_len);
    this.pos=0;
    this.buffers=[];
    const k=model.kernels,device=k.device,{weights,scratch:s}=model.resident;
    this.freq=model.nativeMath?.frequencies??Float32Array.from({length:32},(_,i)=>model.config.rope_theta**(-2*i/model.config.rotary_dim));
    this.trig=new Float32Array(64);
    const allocate=(length,usage=GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST)=>{
      const buf=device.createBuffer({size:length*4,usage});this.buffers.push(buf);return buf;
    };
    this.readback=allocate(model.lookahead?16:1,GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ);
    const scores=this.scores=allocate(16*this.capacity);
    this.layerState=[];
    if(model.tiled)this.bulkScores=allocate(16*this.capacity*model.promptBatch.width);
    if(model.promptBatch){
      this.prefillWidth=model.promptBatch.width;
      this.evalBlock=(ids,want)=>model.promptBatch.eval(this,ids,want);
    }
    if(model.lookahead){
      this.wideVerify=true;
      let inputs;
      this.verify=async ids=>{
        inputs=ids;
        const checkpoint=ids.length>4?device.createCommandEncoder():null;
        for(const layer of this.layerState){
          if(layer.state && !layer.savedState){
            const usage=GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_SRC|GPUBufferUsage.COPY_DST;
            layer.savedState=allocate(3*layer.state.size/4,usage);
            layer.savedHistory=allocate(3*layer.history.size/4,usage);
          }
          if(checkpoint && layer.state){
            checkpoint.copyBufferToBuffer(layer.state,0,layer.savedState,0,layer.state.size);
            checkpoint.copyBufferToBuffer(layer.history,0,layer.savedHistory,0,layer.history.size);
          }
        }
        if(checkpoint)device.queue.submit([checkpoint.finish()]);
        return model.promptSizes.find(b=>b.width===ids.length).eval(this,ids,true,true);
      };
      this.commitVerified=async count=>{
        if(count===inputs.length)return;
        const restore=inputs.length<=4?count:0,slot=restore?restore-1:0;
        const cmd=device.createCommandEncoder();
        for(const {state,history,savedState,savedHistory} of this.layerState){
          if(!state)continue;
          cmd.copyBufferToBuffer(savedState,slot*state.size,state,0,state.size);
          cmd.copyBufferToBuffer(savedHistory,slot*history.size,history,0,history.size);
        }
        device.queue.submit([cmd.finish()]);this.pos-=inputs.length-restore;
        if(!restore)await this.evalBlock(inputs.slice(0,count),false);
      };
    }
    let plan=this.trunk=new DispatchList();
    const add=(entry,resources,groups,groupsY=1)=>{
      if(k.corrections && ['conv','decay','softmax','attend'].includes(entry))resources.push(k.corrections);
      const p=k.pipelines[entry];
      const bind=device.createBindGroup({layout:p.getBindGroupLayout(0),
        entries:resources.map((buffer,binding)=>({binding,resource:{buffer}}))});
      plan.setPipeline(p);plan.setBindGroup(0,bind);plan.dispatchWorkgroups(groups,groupsY);
    };
    for(const [i,kind] of model.config.layer_types.entries()){
      const prefix='blk.'+i+'.';
      const w=name=>weights.get(prefix+name);
      add('norm',[s.x,w('attn_norm.weight'),k.input],1);
      plan.mark(prefix+'norm',k.input);
      k.encode(plan,'resident h',k.input);
      plan.mark(prefix+'unit',k.unit);plan.stage('attention input norm/encoding');
      if(kind==='linear_attention'){
        const usage=GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST;
        const history=allocate(3*8192,usage|(model.lookahead?GPUBufferUsage.COPY_SRC:0));
        const state=allocate(32*128*128,usage|(model.traceState||model.lookahead?GPUBufferUsage.COPY_SRC:0));
        this.layerState.push({history,state});
        k.project(plan,prefix+'la_in_qkv',s.mix);k.project(plan,prefix+'la_in_z',s.z);
        plan.stage('DeltaNet input projections');plan.mark(prefix+'mix',s.mix);plan.mark(prefix+'z',s.z);
        add('conv',[s.mix,w('la_conv.weight'),history,s.conv],64);
        plan.mark(prefix+'conv',s.conv);
        add('qkNorm',[s.conv],16);plan.stage('DeltaNet convolution and QK norm');
        add('decay',[k.input,w('la_in_a.weight'),w('la_in_b.weight'),w('la_A_log'),w('la_dt_bias'),s.gates],model.tiled?32:1);plan.stage('DeltaNet gate projections');
        plan.mark(prefix+'qk',s.conv);plan.mark(prefix+'gates',s.gates);
        add('recurrent',[s.conv,s.z,s.gates,w('la_norm.weight'),state,s.ctx,k.silu],32);
        if(model.traceState)plan.mark(prefix+'state',state);
        plan.stage('DeltaNet recurrent state and output norm');plan.mark(prefix+'ctx',s.ctx);
        k.encode(plan,'resident ctx',s.ctx);k.project(plan,prefix+'la_out',k.output);
      } else {
        const keyRows=model.tiledKeys?Math.ceil(this.capacity/32)*32:this.capacity;
        const keys=allocate(keyRows*512),vals=allocate(this.capacity*512);
        this.layerState.push({keys,vals});
        k.project(plan,prefix+'attn_q',s.mix);k.project(plan,prefix+'attn_k',s.key);k.project(plan,prefix+'attn_v',s.value);
        plan.stage('attention input projections');
        add('prepareQ',[s.mix,w('attn_q_norm.weight'),s.trig],16);
        add('prepareKV',[s.key,w('attn_k_norm.weight'),s.trig,s.pos,s.value,keys,vals],4);
        add('scores',[s.mix,keys,s.pos,scores],0,16);
        add('softmax',[scores,s.pos],model.fused?16:1);
        add('attend',[s.mix,vals,scores,s.pos,s.ctx],16);
        plan.stage('attention and KV');plan.mark(prefix+'ctx',s.ctx);
        k.encode(plan,'resident ctx',s.ctx);k.project(plan,prefix+'attn_output',k.output);
      }
      plan.stage('attention output encoding and projection');plan.mark(prefix+'attention',k.output);
      add('residual',[s.x,k.output],32);
      add('norm',[s.x,w('ffn_norm.weight'),k.input],1);
      plan.mark(prefix+'ffnorm',k.input);
      plan.stage('FFN input norm');k.feedForward(plan,prefix,k.input);
      add('residual',[s.x,k.output],32);
      plan.mark(prefix+'x',s.x);plan.stage('feed-forward');
    }
    plan=this.head=new DispatchList();
    add('norm',[s.x,weights.get('output_norm.weight'),k.input],1);
    k.encode(plan,'resident h',k.input);
    k.project(plan,'output',s.logits);k.project(plan,'output_plane',s.plane);
    add('plane',[s.logits,weights.get('output_plane.rows'),s.plane],Math.ceil(s.plane.size/512));
    add('argmax',[s.logits,s.ids],s.ids.size/4);
    add('selectId',[s.logits,s.ids,s.token],1);
    plan.stage('vocabulary and argmax');
    if(model.mtp)this.draft=createDrafter(this,allocate,new DispatchList());
    if(model.projections.profile && device.features.has('timestamp-query')){
      const count=2*(this.trunk.stages.length+plan.stages.length);
      this.timestamps=device.createQuerySet({type:'timestamp',count});
      this.resolved=allocate(count*2,GPUBufferUsage.QUERY_RESOLVE|GPUBufferUsage.COPY_SRC);
      this.sample=allocate(count*2,GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ);
    }
  }
  dispose(){
    this.timestamps?.destroy();
    for(const p of this.batchProfiles?.values()??[])p.stamps.destroy();
    for(const b of this.buffers)b.destroy();this.buffers=[];
  }
  async eval(id,wantLogits=true) {
    if(this.pos>=this.capacity) throw Error('Model context is full.');
    const {device,resident}=this.model,s=resident.scratch;
    const metrics=this.model.projections.profile;
    const start=metrics?performance.now():0;
    const pos=this.pos++, embedding=await this.model.embedding(id);
    const embedded=metrics?performance.now():0;
    device.queue.writeBuffer(s.x,0,embedding);
    device.queue.writeBuffer(s.pos,0,new Uint32Array([pos]));
    for(let i=0;i<32;i++){
      const a=Math.fround(pos*this.freq[i]);
      this.trig[i]=Math.cos(a);this.trig[32+i]=Math.sin(a);
    }
    device.queue.writeBuffer(s.trig,0,this.model.nativeMath?.trig(pos)??this.trig);
    const cmd=device.createCommandEncoder();
    let captures=[],offset=0,debugBuffer;
    if(this.trace){
      for(const [at,name,buffer] of this.trunk.marks) {
        if(this.trace.has(name)){captures.push({at,name,buffer,offset});offset+=buffer.size;}
      }
      if(offset) debugBuffer=device.createBuffer({size:offset,usage:GPUBufferUsage.MAP_READ|GPUBufferUsage.COPY_DST});
    }
    let begin=0;
    for(const c of captures){
      if(c.at>begin){const part=cmd.beginComputePass();this.trunk.run(part,pos,begin,c.at);part.end();begin=c.at;}
      cmd.copyBufferToBuffer(c.buffer,0,debugBuffer,c.offset,c.buffer.size);
    }
    const regions=[];
    if(this.timestamps && !captures.length){
      for(const plan of wantLogits?[this.trunk,this.head]:[this.trunk]){
        let offset=0;
        for(const {name,end} of plan.stages){
          const index=regions.length*2;
          const pass=cmd.beginComputePass({timestampWrites:{querySet:this.timestamps,beginningOfPassWriteIndex:index,endOfPassWriteIndex:index+1}});
          plan.run(pass,pos,offset,end);pass.end();
          regions.push({name,dispatches:end-offset});offset=end;
        }
      }
      cmd.resolveQuerySet(this.timestamps,0,regions.length*2,this.resolved,0);
      cmd.copyBufferToBuffer(this.resolved,0,this.sample,0,regions.length*16);
    } else {
      const pass=cmd.beginComputePass();
      this.trunk.run(pass,pos,begin);
      if(wantLogits)this.head.run(pass,pos);
      pass.end();
    }
    this.draft?.record(cmd,s.x,[id],pos);
    let readback=this.readback;
    const full=wantLogits==='scores';
    if(wantLogits){
      if(full && !this.sampleScores){
        this.sampleScores=device.createBuffer({size:s.logits.size,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ});
        this.buffers.push(this.sampleScores);
      }
      if(full)readback=this.sampleScores;
      cmd.copyBufferToBuffer(full?s.logits:s.token,0,readback,0,full?s.logits.size:4);
      if(this.draft)cmd.copyBufferToBuffer(this.model.kernels.input,0,this.draft.target,0,4096*4);
    }
    device.queue.submit([cmd.finish()]);
    if(metrics){
      const p=metrics.command??={tokens:0,submissions:0,readbacks:0,uploadBytes:0,downloadBytes:0,embeddingMs:0,encodeAndSubmitMs:0,wallMs:0,dispatches:0};
      p.tokens++;p.submissions++;p.readbacks+=Number(!!wantLogits);p.uploadBytes+=embedding.byteLength+260;
      p.downloadBytes+=full?s.logits.size:wantLogits?4:0;p.embeddingMs+=embedded-start;p.encodeAndSubmitMs+=performance.now()-embedded;
      p.dispatches+=this.trunk.operations.length+(wantLogits?this.head.operations.length:0);
      if(regions.length){
        await this.sample.mapAsync(GPUMapMode.READ,0,regions.length*16);
        const stamps=new BigUint64Array(this.sample.getMappedRange(0,regions.length*16));
        for(const [i,r] of regions.entries()){
          const stage=metrics[r.name]??={gpuMs:0,dispatches:0};
          stage.gpuMs+=Number(stamps[2*i+1]-stamps[2*i])/1e6;stage.dispatches+=r.dispatches;
        }
        this.sample.unmap();
      } else await device.queue.onSubmittedWorkDone();
      p.wallMs+=performance.now()-start;
    }
    if(debugBuffer){
      await debugBuffer.mapAsync(GPUMapMode.READ);
      const data=debugBuffer.getMappedRange();
      for(const c of captures)this.trace.set(c.name,new Float32Array(data,c.offset,c.buffer.size/4).slice());
      debugBuffer.unmap();debugBuffer.destroy();
    }
    if(!wantLogits){
      // Bound outstanding work, including the time needed to honour Stop.
      if(this.pos%4===0) await device.queue.onSubmittedWorkDone();
      return null;
    }
    await readback.mapAsync(GPUMapMode.READ);
    try{
      const data=readback.getMappedRange();
      return full?new Float32Array(data).slice():new Uint32Array(data)[0];
    }finally{readback.unmap();}
  }
}
