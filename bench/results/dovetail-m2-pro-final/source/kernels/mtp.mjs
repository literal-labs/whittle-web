// The checkpoint's one-layer multi-token predictor proposes IDs. Only the target
// verifier can commit tokens or update the conversation's target recurrent state.
export const mergeDraftLogits=`
@group(0) @binding(0) var<storage,read_write> logits:array<f32>;
@group(0) @binding(1) var<storage,read> plane:array<f32>;
@compute @workgroup_size(128) fn main(@builtin(global_invocation_id) id:vec3u){
  if(id.x>=arrayLength(&logits)){return;}
  let u=bitcast<u32>(logits[id.x]+plane[id.x]);
  logits[id.x]=bitcast<f32>((u+32767u+((u>>16u)&1u))&0xffff0000u);
}`;
export const selectDraftId=`
@group(0) @binding(0) var<storage,read> logits:array<f32>;
@group(0) @binding(1) var<storage,read> ids:array<u32>;
@group(0) @binding(2) var<storage,read> rows:array<f32>;
@group(0) @binding(3) var<storage,read_write> token:array<u32>;
@group(0) @binding(4) var<storage,read_write> planeIndex:array<u32>;
@compute @workgroup_size(1) fn main(){
  var best=ids[0];for(var i=1u;i<arrayLength(&ids);i++){let j=ids[i];if(logits[j]>logits[best]){best=j;}}
  token[0]=u32(rows[best]);planeIndex[0]=best;
}`;
// The runner-up among subgroup winners gives a cheap upper bound on the true
// logit margin. Calibrate that observed margin on this conversation's target IDs.
export const selectDraftMargin=selectDraftId.replace('var best=ids[0];','var second=-3.402823466e38f;var best=ids[0];')
  .replace('if(logits[j]>logits[best]){best=j;}',
    'if(logits[j]>logits[best]){second=logits[best];best=j;}else{second=max(second,logits[j]);}')
  .replace('planeIndex[0]=best','planeIndex[0]=bitcast<u32>(logits[best]-second)');
export const unpackDraftEmbedding=`
@group(0) @binding(0) var<storage,read> a:array<u32>;
@group(0) @binding(1) var<storage,read> b:array<u32>;
@group(0) @binding(2) var<storage,read> c:array<u32>;
@group(0) @binding(3) var<storage,read> d:array<u32>;
@group(0) @binding(4) var<storage,read> index:array<u32>;
@group(0) @binding(5) var<storage,read_write> x:array<f32>;
@compute @workgroup_size(128) fn main(@builtin(global_invocation_id) id:vec3u){
  let row=index[0];let pair=(row%8192u)*2048u+id.x;var w=0u;
  switch(row/8192u){case 0u:{w=a[pair];}case 1u:{w=b[pair];}case 2u:{w=c[pair];}default:{w=d[pair];}}
  x[id.x*2u]=bitcast<f32>(w<<16u);x[id.x*2u+1u]=bitcast<f32>(w&0xffff0000u);
}`;

export function createDrafter(session,allocate,plan){
  const {model,capacity}=session,{device,kernels:k,resident:{weights,scratch:s}}=model;
  const {cat,hidden,logits,groups,index,args}=model.draftScratch??=Object.fromEntries(
    Object.entries({cat:8192,hidden:4096,logits:s.plane.size/4,groups:Math.ceil(s.plane.size/4096),index:1,args:3*65})
      .map(([name,length])=>[name,k.buffer('draft '+name,length)]));
  const keyRows=model.tiledKeys?Math.ceil(capacity/32)*32:capacity;
  const keys=allocate(keyRows*512),values=allocate(capacity*512);
  const usage=GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_SRC|GPUBufferUsage.COPY_DST;
  const target=allocate(4096*16,usage);
  const prefixRows=8,rawPrefix=allocate(prefixRows*4096,usage);
  const positions=new Int32Array(prefixRows).fill(-1),inputIds=new Int32Array(prefixRows);
  const add=(name,resources,gx,gy=1)=>{
    const pipeline=k.pipelines[name];
    const bind=device.createBindGroup({layout:pipeline.getBindGroupLayout(0),
      entries:resources.map((r,binding)=>({binding,resource:r.buffer?r:{buffer:r}}))});
    plan.setPipeline(pipeline);plan.setBindGroup(0,bind);plan.dispatchWorkgroups(gx,gy);
  };
  const dimensions=4096*4,prefix='mtp.blk.0.';
  add('norm',[s.x,weights.get('mtp.pre_fc_norm_embedding.weight'),{buffer:cat,offset:0,size:dimensions}],1);
  add('norm',[hidden,weights.get('mtp.pre_fc_norm_hidden.weight'),{buffer:cat,offset:dimensions,size:dimensions}],1);
  k.encode(plan,'draft cat',cat);k.project(plan,'mtp.fc',s.x);
  add('norm',[s.x,weights.get(prefix+'attn_norm.weight'),k.input],1);
  k.encode(plan,'resident h',k.input);
  k.project(plan,prefix+'attn_q',s.mix);k.project(plan,prefix+'attn_k',s.key);k.project(plan,prefix+'attn_v',s.value);
  add('prepareQ',[s.mix,weights.get(prefix+'attn_q_norm.weight'),s.trig],16);
  add('prepareKV',[s.key,weights.get(prefix+'attn_k_norm.weight'),s.trig,s.pos,s.value,keys,values],4);
  const kvEnd=plan.operations.length;
  add('scores',[s.mix,keys,s.pos,session.scores],0,16);
  add('softmax',[session.scores,s.pos,k.corrections],16);
  add('attend',[s.mix,values,session.scores,s.pos,s.ctx,k.corrections],16);
  k.encode(plan,'resident ctx',s.ctx);k.project(plan,prefix+'attn_output',k.output);
  add('residual',[s.x,k.output],32);
  add('norm',[s.x,weights.get(prefix+'ffn_norm.weight'),k.input],1);
  k.feedForward(plan,prefix,k.input);add('residual',[s.x,k.output],32);
  add('norm',[s.x,weights.get('mtp.norm.weight'),hidden],1);
  k.encode(plan,'draft hidden',hidden);
  k.project(plan,'mtp.output',logits);k.project(plan,'output_plane',s.plane);
  add('mergeDraftLogits',[logits,s.plane],Math.ceil(logits.size/512));
  add('argmax',[logits,groups],groups.size/4);
  add(model.draftConfidence?'selectDraftMargin':'selectDraftId',[logits,groups,weights.get('output_plane.rows'),s.token,index],1);
  const draftEnd=plan.operations.length;
  if(model.draftEmbeddings)add('unpackDraftEmbedding',[...model.draftEmbeddings,index,s.x],16);

  const prefixNorm=device.createBindGroup({layout:k.pipelines.norm.getBindGroupLayout(0),
    entries:[s.mix,weights.get('output_norm.weight'),hidden].map((buffer,binding)=>({binding,resource:{buffer}}))});
  let start=0,targetRow=0,pending=[],seedEnd=0;
  const seen=new Uint32Array(6),matched=new Uint32Array(6),bins=[];
  const prior=[.45,.56,.66,.78,.89,.97];
  const writeInput=async(id,position)=>{
    device.queue.writeBuffer(s.x,0,await model.embedding(id));
    device.queue.writeBuffer(s.pos,0,new Uint32Array([position-start]));
    device.queue.writeBuffer(s.trig,0,model.nativeMath.trig(position));
  };
  return {target,adaptive:!!model.draftConfidence,
    feedback(accepted,checked){
      for(let i=0;i<bins.length && i<checked;i++){
        seen[bins[i]]++;if(i<accepted)matched[bins[i]]++;
      }
    },
    record(cmd,buffer,ids,position){
      for(let i=Math.max(0,ids.length-prefixRows);i<ids.length;){
        const slot=(position+i)%prefixRows,length=Math.min(ids.length-i,prefixRows-slot);
        cmd.copyBufferToBuffer(buffer,i*dimensions,rawPrefix,slot*dimensions,length*dimensions);
        for(let j=0;j<length;j++){positions[slot+j]=position+i+j;inputIds[slot+j]=ids[i+j];}
        i+=length;
      }
    },
    begin(){
      start=seedEnd=session.pos-1;targetRow=0;pending=[];
      while(start>0 && seedEnd-start<prefixRows-1 && positions[(start-1)%prefixRows]===start-1)start--;
    },
    commit(count,output){
      targetRow=count-1;
      if(output.length>4){start=seedEnd=session.pos-1;pending=[];}
      else pending=output.slice(0,count-1);
    },
    async next(first,count,suffix){
      const ids=[];let id=first,probability=1,expected=1;
      bins.length=0;
      const metrics=model.projections.profile;
      const traffic=metrics?(metrics.draftCommands??={submissions:0,resultReadbacks:0,resultReadbackBytes:0,uploadBytes:0}):null;
      const submit=(cmd,uploaded,returned=0)=>{
        device.queue.submit([cmd.finish()]);
        if(traffic){
          traffic.submissions++;traffic.uploadBytes+=uploaded;traffic.resultReadbacks+=Number(returned>0);
          traffic.resultReadbackBytes+=returned;
        }
      };
      for(let position=start;position<seedEnd;position++){
        await writeInput(inputIds[(position+1)%prefixRows],position);
        const cmd=device.createCommandEncoder();
        cmd.copyBufferToBuffer(rawPrefix,(position%prefixRows)*dimensions,s.mix,0,dimensions);
        const pass=cmd.beginComputePass();
        pass.setPipeline(k.pipelines.norm);pass.setBindGroup(0,prefixNorm);pass.dispatchWorkgroups(1);
        plan.run(pass,position-start,0,kvEnd);pass.end();submit(cmd,dimensions+260);
      }
      seedEnd=start;
      for(let row=0;row<pending.length;row++){
        const position=session.pos-1-pending.length+row;
        await writeInput(pending[row],position);
        const cmd=device.createCommandEncoder();
        cmd.copyBufferToBuffer(target,row*dimensions,hidden,0,dimensions);
        const pass=cmd.beginComputePass();plan.run(pass,position-start,0,kvEnd);pass.end();
        submit(cmd,dimensions+260);
      }
      pending=[];
      if(model.draftEmbeddings && !suffix){
        const cmds=device.createCommandEncoder(),words=new Uint32Array(65*count);
        const values=new Float32Array(words.buffer);
        device.queue.writeBuffer(s.x,0,await model.embedding(first));
        cmds.copyBufferToBuffer(target,targetRow*dimensions,hidden,0,dimensions);
        for(let i=0;i<count;i++){
          const pos=session.pos-1+i,offset=i*65;
          words[offset]=pos-start;values.set(model.nativeMath.trig(pos),offset+1);
          cmds.copyBufferToBuffer(args,offset*4,s.pos,0,4);
          cmds.copyBufferToBuffer(args,(offset+1)*4,s.trig,0,256);
          const pass=cmds.beginComputePass();plan.run(pass,pos-start,0,i+1===count?draftEnd:undefined);pass.end();
          cmds.copyBufferToBuffer(s.token,0,session.readback,i*4,4);
        }
        device.queue.writeBuffer(args,0,words);submit(cmds,dimensions+words.byteLength,count*4);
        await session.readback.mapAsync(GPUMapMode.READ);
        try{return Array.from(new Uint32Array(session.readback.getMappedRange(),0,count));}finally{session.readback.unmap();}
      }
      for(let i=0;i<count;i++){
        const position=session.pos-1+i,slot=position-start;
        await writeInput(id,position);
        const cmd=device.createCommandEncoder();
        if(!i)cmd.copyBufferToBuffer(target,targetRow*dimensions,hidden,0,dimensions);
        const pass=cmd.beginComputePass();plan.run(pass,slot,0,suffix?kvEnd:draftEnd);pass.end();
        if(suffix){submit(cmd,dimensions+260);return suffix;}
        cmd.copyBufferToBuffer(s.token,0,session.readback,0,4);
        if(model.draftConfidence)cmd.copyBufferToBuffer(index,0,session.readback,4,4);
        submit(cmd,dimensions+260,model.draftConfidence?8:4);
        await session.readback.mapAsync(GPUMapMode.READ);
        let margin;
        try{
          const bytes=session.readback.getMappedRange();id=new Uint32Array(bytes)[0];
          if(model.draftConfidence)margin=new Float32Array(bytes)[1];
        }finally{session.readback.unmap();}
        ids.push(id);
        if(model.draftConfidence){
          const bin=Number(margin>=.5)+Number(margin>=1)+Number(margin>=2)+Number(margin>=4)+Number(margin>=8);
          bins.push(bin);
          probability*=(8*prior[bin]+matched[bin])/(8+seen[bin]);
          expected+=probability;
          // Measured target cost grows by about 45% from two to four rows.
          // A third proposal pays off when it adds roughly 15% useful work.
          if(i===0 && probability<.64 || i===1 && probability*.68/expected<.15)break;
        }
      }
      return ids;
    }};
}
