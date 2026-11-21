import {historySnapshots,recurrentSnapshots} from './lookahead.mjs';
import {ballotPack} from './ballot-pack.mjs';
import {bulkDelta,bulkAttention} from './bulk-delta.mjs';
import {subgroupDot} from './quant-dot.mjs';
import {multiShader} from './batch.mjs';
import {activationCode,unpack,gate,fusedDot} from './webgpu.mjs';
import {decoderShaders} from './decoder-shaders.mjs';

function row(buffer,index,elements){
  return {buffer,offset:index*elements*4,size:elements*4};
}

// Specialize row addressing in the shared scalar kernels. Workgroup Y selects the
// prompt row; the order of floating-point operations inside each row is unchanged.
function batchEncoder(n,subgroupRms) {
  return (subgroupRms?'enable subgroups;\n':'')+'var<private> rowOffset:u32;\n'+activationCode(true,subgroupRms)
    .replaceAll('arrayLength(&rotated)',n+'u')
    .replaceAll('rotated[','rotated[rowOffset+')
    .replace('let off=g.x*512u;',`rowOffset=g.y*${n}u; let off=g.x*512u;`)
    .replaceAll('x[off','x[rowOffset+off')
    .replace('fn scale(@builtin(local_invocation_index)', 'fn scale(@builtin(workgroup_id) g:vec3u,@builtin(local_invocation_index)')
    .replace('let s=sumSquares(',`rowOffset=g.y*${n}u;let s=sumSquares(`)
    .replace('unit[0]=','unit[g.y]=')
    .replace('let chunk=gid.x;',`rowOffset=gid.y*${n}u;let chunk=gid.x;`)
    .replace(',unit[0])',',unit[gid.y])')
    .replace('bits[chunk*8u+b]',`bits[gid.y*${n/4}u+chunk*8u+b]`);
}
export class PromptBatch {
  static async create(model,width=16) {
    const b=new PromptBatch(model,width);
    const d=decoderShaders(model.config.rms_norm_eps,true,!!model.nativeMath,model.fused,model);
    const tokens=Math.min(4,width);
    const sources=[
      [model.subgroup?subgroupDot(model.signedBatch?{rows:4,tokens,kLanes:8,twosComplement:true}:{rows:4,tokens}):model.fused?fusedDot(multiShader,true):multiShader,{'main':'dot'}],
      [(model.subgroupRms?'enable subgroups;\n':'')+'var<private> rowOffset:u32;\n'+d.norm
        .replace('let sum=sumSquares(','rowOffset=group.y*4096u;let sum=sumSquares(')
        .replaceAll('x[','x[rowOffset+').replaceAll('y[i]','y[rowOffset+i]'),{main:'norm'}],
      [unpack.replace('output[i]','output[gid.y*arrayLength(&scalars)+i]')
        .replace('dots[i]','dots[gid.y*arrayLength(&scalars)+i]').replace('unit[0]','unit[gid.y]'),{dequant:'dequant'}],
      [gate,{gateUp:'gateUp'}],[d.residual,{main:'residual'}],
    ];
    if(model.signedBatch)sources.push([subgroupDot({rows:2,tokens,kLanes:16,twosComplement:true}),{main:'wideDot'}]);
    if(model.tiled){
      const bulk={...bulkDelta(d,width,model.config.rms_norm_eps,b.variable),...bulkAttention(d,width)};
      if(model.lookahead && width<=16){
        if(width<=4){
          bulk.historySnapshots=historySnapshots;
          bulk.recurrentSnapshots=recurrentSnapshots(bulk.bulkRecurrent,width);
        }
        const vocab=model.config.n_vocab+'u',groups=Math.ceil(model.config.n_vocab/1024)+'u';
        bulk.verifyPlane=d.plane.replaceAll('scores[i]','scores[id.y*'+vocab+'+i]')
          .replace('delta[id.x]','delta[id.y*arrayLength(&rows)+id.x]');
        bulk.verifyArgmax=d.argmax.replace('arrayLength(&scores)',vocab)
          .replaceAll('scores[i]','scores[group.y*'+vocab+'+i]')
          .replace('ids[group.x]','ids[group.y*'+groups+'+group.x]');
        bulk.verifySelect=d.selectId.replace('fn main()','fn main(@builtin(workgroup_id) g:vec3u)')
          .replace('arrayLength(&ids)',groups).replaceAll('ids[','ids[g.y*'+groups+'+')
          .replaceAll('scores[','scores[g.y*'+vocab+'+').replace('token[0]','token[g.y]');
      }
      for(const [name,code] of Object.entries(bulk))sources.push([code,{main:name}]);
    }
    for(const n of [4096,12288]){
      const entries={rotate:'rotate'+n,scale:'scale'+n};
      if(model.tiled)sources.push([ballotPack(n,model.signedBatch),{main:'pack'+n}]);
      else entries.pack='pack'+n;
      sources.push([batchEncoder(n,model.subgroupRms),entries]);
    }
    model.promptPipelines??=new Map();
    await Promise.all(sources.map(async ([code,names])=>{
      for(const [entryPoint,name] of Object.entries(names)){
        const key=entryPoint+' '+code;
        if(!model.promptPipelines.has(key)){
          const module=model.device.createShaderModule({code,label:name});
          model.promptPipelines.set(key,model.device.createComputePipelineAsync({label:name,layout:'auto',compute:{module,entryPoint}}));
        }
        b.pipelines[name]=await model.promptPipelines.get(key);
      }
    }));
    return b;
  }
  constructor(model,width){
    this.model=model;this.width=width;this.pipelines={};this.shapes=new Map();
    this.variable=model.variablePrompt && width===64;
    this.scratch={};
    const k=model.kernels;
    for(const [name,length] of Object.entries({x:4096,h:4096,delta:4096,ctx:4096,gate:12288,up:12288,
      mix:8192,z:4096,conv:8192,gates:64,key:1024,value:1024,pos:64,trig:64,unit:1,rotated:12288,
      bits:12288/4,sums:12288})) this.scratch[name]=k.buffer('batch '+name,width*length,
        this.variable && name==='pos'?GPUBufferUsage.UNIFORM:0);
    if(model.lookahead && width<=16){
      for(const name of ['logits','plane','ids','token']){
        this.scratch[name]=k.buffer('verify '+name,width*model.resident.scratch[name].size/4);
      }
    }
  }
  shape(name,chunk,w){
    const key=name+':'+chunk.row;
    if(!this.shapes.has(key)){
      const shape=this.model.device.createBuffer({size:16,usage:GPUBufferUsage.UNIFORM,mappedAtCreation:true});
      new Uint32Array(shape.getMappedRange()).set([w.width/32,chunk.count,chunk.row,w.scale.length]);shape.unmap();
      this.shapes.set(key,shape);
    }
    return this.shapes.get(key);
  }
  plan(session,verify){
    const width=this.width;
    const model=this.model,k=model.kernels,s=this.scratch,ops=[];
    const add=(pipeline,resources,x,y=1,posSlot=-1,z=1)=>{
      const bind=model.device.createBindGroup({layout:pipeline.getBindGroupLayout(0),
        entries:resources.flatMap((res,binding)=>res?[{binding,resource:res.buffer?res:{buffer:res}}]:[])});
      const op={pipeline,bind,x,y,posSlot,z};
      ops.push(op);return op;
    };
    const mark=(name,buffer)=>{if(session.trace?.has(name))ops.push({capture:name,buffer});};
    const bat=(name,resources,gx,gy=width)=>{
      const op=add(this.pipelines[name],resources,gx,gy);
      if(this.variable && gy===width)op.rowsPerY=1;
      return op;
    };
    const flat=(name,resources,groups)=>{
      const op=bat(name,resources,groups*width,1);
      if(this.variable)op.groupsPerRow=groups;
    };
    const encode=(input,n)=>{
      bat('rotate'+n,[input,k.signs,s.rotated],n/512);
      bat('scale'+n,[null,null,s.rotated,s.unit],1);
      bat('pack'+n,[null,null,s.rotated,s.unit,s.bits],Math.ceil(n/(model.tiled?128:2048)));
    };
    const project=(name,dest)=>{
      const w=model.projections.weights.get(name);
      if(model.fused){
        const wide=model.signedBatch && w.width===12288;
        const outputs=model.signedBatch && !wide?64:model.subgroup?16:8;
        for(const c of w.chunks){
          const op=bat(wide?'wideDot':'dot',[s.bits,c.pn,c.lv,dest,this.shape(name,c,w),s.unit,k.scaleBuffers.get(name)],
            Math.ceil(c.count/outputs),model.subgroup?width/Math.min(4,width):width);
          if(this.variable)op.rowsPerY=4;
        }
        return;
      }
      for(const c of w.chunks)bat('dot',[s.bits,c.pn,c.lv,s.sums,this.shape(name,c,w)],Math.ceil(c.count/8));
      bat('dequant',[s.sums,k.scaleBuffers.get(name),s.unit,dest],Math.ceil(w.scale.length/128));
    };
    for(const [i,kind] of model.config.layer_types.entries()){
      const p='blk.'+i+'.',w=name=>model.resident.weights.get(p+name),state=session.layerState[i];
      const projectLayer=(name,dest)=>project(p+name,dest);
      bat('norm',[s.x,w('attn_norm.weight'),s.h],1);
      mark(p+'norm',s.h);encode(s.h,4096);
      const linear=kind==='linear_attention';
      if(linear){projectLayer('la_in_qkv',s.mix);projectLayer('la_in_z',s.z);}
      else{projectLayer('attn_q',s.mix);projectLayer('attn_k',s.key);projectLayer('attn_v',s.value);}
      if(linear && model.tiled){
        bat('bulkConv',[s.mix,w('la_conv.weight'),state.history,s.conv,k.corrections],64);
        if(verify && width<=4)bat('historySnapshots',[s.mix,state.history,state.savedHistory],192,width-1);
        bat('history',this.variable?[s.mix,state.history,s.pos]:[s.mix,state.history],width===2?64:192,1);
        bat('bulkQK',[s.conv],16);
        bat('bulkDecay',[s.h,w('la_in_a.weight'),w('la_in_b.weight'),w('la_A_log'),w('la_dt_bias'),s.gates,k.corrections],32);
        const recurrence=[s.conv,s.z,s.gates,w('la_norm.weight'),state.state,s.ctx,k.silu];
        if(this.variable)recurrence.push(s.pos);
        if(verify && width<=4)recurrence.push(state.savedState);
        bat(verify && width<=4?'recurrentSnapshots':'bulkRecurrent',recurrence,32,1);
      }else if(model.tiled){
        bat('batchQ',[s.mix,w('attn_q_norm.weight'),s.trig],16);
        bat('batchKV',[s.key,w('attn_k_norm.weight'),s.trig,s.pos,s.value,state.keys,state.vals],4);
        add(this.pipelines.batchScores,[s.mix,state.keys,s.pos,session.bulkScores],0,16,width-1,width);
        bat('batchSoftmax',[session.bulkScores,s.pos,k.corrections],16);
        bat('batchAttend',[s.mix,state.vals,session.bulkScores,s.pos,s.ctx,k.corrections],16);
      }else for(let slot=0;slot<width;slot++){
        const r=(name,n)=>row(s[name],slot,n);
        const scalar=(name,res,gx,gy=1,ps=-1)=>{
          if(k.corrections && ['conv','decay','softmax','attend'].includes(name))res.push(k.corrections);
          add(k.pipelines[name],res,gx,gy,ps);
        };
        if(linear){
          scalar('conv',[r('mix',8192),w('la_conv.weight'),state.history,r('conv',8192)],64);
          scalar('qkNorm',[r('conv',8192)],16);
          scalar('decay',[r('h',4096),w('la_in_a.weight'),w('la_in_b.weight'),w('la_A_log'),w('la_dt_bias'),r('gates',64)],1);
          scalar('recurrent',[r('conv',8192),r('z',4096),r('gates',64),w('la_norm.weight'),state.state,r('ctx',4096),k.silu],32);
        }else{
          scalar('prepareQ',[r('mix',8192),w('attn_q_norm.weight'),r('trig',64)],16);
          scalar('prepareKV',[r('key',1024),w('attn_k_norm.weight'),r('trig',64),r('pos',64),r('value',1024),state.keys,state.vals],4);
          scalar('scores',[r('mix',8192),state.keys,r('pos',64),session.scores],0,16,slot);
          scalar('softmax',[session.scores,r('pos',64)],model.fused?16:1);
          scalar('attend',[r('mix',8192),state.vals,session.scores,r('pos',64),r('ctx',4096)],16);
        }
      }
      mark(p+'ctx',s.ctx);encode(s.ctx,4096);projectLayer(linear?'la_out':'attn_output',s.delta);
      mark(p+'attention',s.delta);
      flat('residual',[s.x,s.delta],32);
      bat('norm',[s.x,w('ffn_norm.weight'),s.h],1);
      mark(p+'ffnorm',s.h);encode(s.h,4096);projectLayer('ffn_gate',s.gate);projectLayer('ffn_up',s.up);
      flat('gateUp',[s.gate,s.up,k.silu],96);
      encode(s.gate,12288);projectLayer('ffn_down',s.delta);
      flat('residual',[s.x,s.delta],32);mark(p+'x',s.x);
    }
    if(verify){
      const weights=model.resident.weights;
      bat('norm',[s.x,weights.get('output_norm.weight'),s.h],1);
      encode(s.h,4096);project('output',s.logits);project('output_plane',s.plane);
      bat('verifyPlane',[s.logits,weights.get('output_plane.rows'),s.plane],Math.ceil(weights.get('output_plane.rows').size/512));
      bat('verifyArgmax',[s.logits,s.ids],Math.ceil(model.config.n_vocab/1024));
      bat('verifySelect',[s.logits,s.ids,s.token],1);
    }
    return ops;
  }
  async eval(session,ids,wantLogits,verify=false){
    const variable=this.variable && !verify && ids.length>=3 && ids.length<=this.width;
    const width=variable?ids.length:this.width;
    if(ids.length!==width){
      let logits,at=0;
      while(at<ids.length){
        const smaller=this.model.promptSizes?.find(b=>b.width<width && b.width<=ids.length-at);
        if(smaller){
          const block=ids.slice(at,at+smaller.width);at+=block.length;
          logits=await smaller.eval(session,block,wantLogits && at===ids.length);
        }else{logits=await session.eval(ids[at++],wantLogits && at===ids.length);}
      }
      return logits;
    }
    if(session.pos+width>session.capacity)throw Error('Model context is full.');
    const model=this.model,device=model.device,s=this.scratch,first=session.pos;
    session.batchPlans??=new Map();
    const key=verify?'verify'+width:this.width;
    if(!session.batchPlans.has(key))session.batchPlans.set(key,this.plan(session,verify));
    const plan=session.batchPlans.get(key);
    const metrics=model.projections.profile,started=metrics?performance.now():0;
    const embeddings=await Promise.all(ids.map(id=>model.embedding(id)));
    const embedded=metrics?performance.now():0;
    const rows=new Float32Array(width*4096),trig=new Float32Array(width*64),pos=new Uint32Array(width*64);
    for(let t=0;t<width;t++){
      rows.set(embeddings[t],t*4096);pos[t*64]=first+t;
      if(model.nativeMath)trig.set(model.nativeMath.trig(first+t),t*64);
      else for(let j=0;j<32;j++){
        const a=Math.fround((first+t)*session.freq[j]);
        trig[t*64+j]=Math.cos(a);trig[t*64+j+32]=Math.sin(a);
      }
    }
    if(variable)pos[1]=width;
    device.queue.writeBuffer(s.x,0,rows);device.queue.writeBuffer(s.trig,0,trig);device.queue.writeBuffer(s.pos,0,pos);
    const cmd=device.createCommandEncoder();
    let pass,last,debug,profile;
    if(metrics && !session.trace && device.features.has('timestamp-query')){
      session.batchProfiles??=new Map();
      if(!session.batchProfiles.has(key)){
        const regions=plan.reduce((n,op,i)=>n+Number(!i || op.pipeline!==plan[i-1].pipeline),0);
        const stamps=device.createQuerySet({type:'timestamp',count:regions*2});
        const resolve=device.createBuffer({size:regions*16,usage:GPUBufferUsage.QUERY_RESOLVE|GPUBufferUsage.COPY_SRC});
        const read=device.createBuffer({size:regions*16,usage:GPUBufferUsage.MAP_READ|GPUBufferUsage.COPY_DST});
        session.buffers.push(resolve,read);
        session.batchProfiles.set(key,{stamps,resolve,read,regions});
      }
      profile=session.batchProfiles.get(key);
    }else pass=cmd.beginComputePass();
    const regions=[];
    const captures=[];
    const captureBytes=op=>op.buffer.size*width/this.width;
    if(session.trace){
      const bytes=plan.reduce((n,op)=>n+(op.capture?captureBytes(op):0),0);
      if(bytes)debug=device.createBuffer({size:bytes,usage:GPUBufferUsage.MAP_READ|GPUBufferUsage.COPY_DST});
    }
    for(const op of plan){
      if(op.capture){
        const offset=captures.length?captures.at(-1).end:0;
        const size=captureBytes(op);
        pass.end();cmd.copyBufferToBuffer(op.buffer,0,debug,offset,size);
        captures.push({name:op.capture,offset,end:offset+size});
        pass=cmd.beginComputePass();last=null;continue;
      }
      if(last!==op.pipeline){
        if(profile){
          pass?.end();
          const index=regions.length*2;
          pass=cmd.beginComputePass({timestampWrites:{querySet:profile.stamps,beginningOfPassWriteIndex:index,endOfPassWriteIndex:index+1}});
          regions.push(op.pipeline.label);
        }
        pass.setPipeline(op.pipeline);last=op.pipeline;
      }
      let x=op.posSlot<0?op.x:Math.ceil((first+op.posSlot+1)/32),y=op.y,z=op.z;
      if(variable){
        if(op.groupsPerRow)x=op.groupsPerRow*width;
        if(op.rowsPerY)y=Math.ceil(width/op.rowsPerY);
        if(op.z===this.width){z=width;x=Math.ceil((first+width)/32);}
      }
      pass.setBindGroup(0,op.bind);pass.dispatchWorkgroups(x,y,z);
    }
    pass.end();session.pos+=width;
    if(!verify)session.draft?.record(cmd,s.x,ids,first);
    if(verify){
      cmd.copyBufferToBuffer(s.token,0,session.readback,0,width*4);
      if(session.draft)cmd.copyBufferToBuffer(s.h,0,session.draft.target,0,width*4096*4);
    }else if(wantLogits){
      cmd.copyBufferToBuffer(s.x,(width-1)*4096*4,model.resident.scratch.x,0,4096*4);
      const head=cmd.beginComputePass();session.head.run(head,first+width-1);head.end();
      cmd.copyBufferToBuffer(model.resident.scratch.token,0,session.readback,0,4);
      if(session.draft)cmd.copyBufferToBuffer(model.kernels.input,0,session.draft.target,0,4096*4);
    }
    if(profile){
      cmd.resolveQuerySet(profile.stamps,0,2*regions.length,profile.resolve,0);
      cmd.copyBufferToBuffer(profile.resolve,0,profile.read,0,profile.read.size);
    }
    device.queue.submit([cmd.finish()]);
    const submitted=metrics?performance.now():0;
    if(profile){
      await profile.read.mapAsync(GPUMapMode.READ);
      const times=new BigUint64Array(profile.read.getMappedRange());
      const category=verify?((metrics.verifier??={})[width]??={}):metrics;
      const groups=verify?(category.stages??={}):(metrics.promptStages??={});
      for(const [i,name] of regions.entries()){
        const stage=groups[name]??={gpuMs:0,passCount:0};
        stage.gpuMs+=Number(times[i*2+1]-times[i*2])/1e6;stage.passCount++;
      }
      profile.read.unmap();
      const key=verify?'commands':'promptBatches';
      const counters=category[key]??={tokens:0,submissions:0,dispatches:0,resultReadbacks:0,
        uploadBytes:0,resultReadbackBytes:0,embeddingMs:0,encodeAndSubmitMs:0,wallMs:0};
      counters.tokens+=width;counters.submissions++;counters.wallMs+=performance.now()-started;
      counters.dispatches+=plan.length+(wantLogits&&!verify?session.head.operations.length:0);
      counters.resultReadbacks+=Number(wantLogits);counters.resultReadbackBytes+=wantLogits?(verify?width*4:4):0;
      counters.uploadBytes+=rows.byteLength+trig.byteLength+pos.byteLength;
      counters.embeddingMs+=embedded-started;counters.encodeAndSubmitMs+=submitted-embedded;
    }
    if(debug){
      try{
        await debug.mapAsync(GPUMapMode.READ);const bytes=debug.getMappedRange();
        for(const c of captures)session.trace.set(c.name,new Float32Array(bytes,c.offset,(c.end-c.offset)/4).slice());
      }finally{debug.destroy();}
    }
    if(!wantLogits){await device.queue.onSubmittedWorkDone();return null;}
    await session.readback.mapAsync(GPUMapMode.READ);
    try{const ids=new Uint32Array(session.readback.getMappedRange());return verify?Array.from(ids.subarray(0,width)):ids[0];}finally{session.readback.unmap();}
  }
}
