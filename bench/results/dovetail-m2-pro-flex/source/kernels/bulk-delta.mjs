// Cooperating lanes load both full-precision gate rows contiguously. The final
// sums retain the exact left-to-right FP32 addition order of the native CPU.
export function coalescedDecay(original) {
  const start=original.indexOf('@compute @workgroup_size(32)');
  const gates=original.slice(original.indexOf('let x=a+bias[head];',start))
    .replace('gates[head]','gates[g.y*64u+head]').replace('gates[32u+head]','gates[g.y*64u+32u+head]');
  return original.slice(0,start)+`
  var<workgroup> products:array<f32,4096>;
  @compute @workgroup_size(128) fn main(@builtin(workgroup_id) g:vec3u,@builtin(local_invocation_index) lane:u32){
    let head=g.x;let row=g.y*4096u;var a=0f;
    for(var i=lane;i<4096u;i+=128u){products[i]=h[row+i]*wa[head*4096u+i];}
    workgroupBarrier();
    if(lane==0u){for(var i=0u;i<4096u;i++){a+=products[i];}}
    workgroupBarrier();
    for(var i=lane;i<4096u;i+=128u){products[i]=h[row+i]*wb[head*4096u+i];}
    workgroupBarrier();
    if(lane==0u){var b=0f;for(var i=0u;i<4096u;i++){b+=products[i];}
    `+gates+'}';
}

// Process a complete prompt block within each recurrent head. Its state is read
// once into a lane's private column and written once after all positions advance.
export function bulkDelta(d,width,epsilon,variable=false) {
  const conv=d.conv.slice(0,d.conv.indexOf('@compute @workgroup_size(128)'))+`
    fn windowValue(t:i32,ch:u32)->f32{
      if(t<0){return history[u32(t+3)*8192u+ch];}
      return mixed[u32(t)*8192u+ch];
    }
    @compute @workgroup_size(128) fn main(@builtin(global_invocation_id) id:vec3u){
      let i=id.x;let t=i32(id.y);
      var v=fma(windowValue(t-3,i),taps[4u*i],0f);
      v=fma(windowValue(t-2,i),taps[4u*i+1u],v);
      v=fma(windowValue(t-1,i),taps[4u*i+2u],v);
      v=fma(windowValue(t,i),taps[4u*i+3u],v);
      outvec[id.y*8192u+i]=divide(v,1f+ex(-v));
    }`;
  const history=`
    @group(0) @binding(0) var<storage,read> mixed:array<f32>;
    @group(0) @binding(1) var<storage,read_write> history:array<f32>;
    ${variable?'@group(0) @binding(2) var<storage,read> positions:array<u32>;':''}
    @compute @workgroup_size(128) fn main(@builtin(global_invocation_id) id:vec3u){
      ${width===2?`let ch=id.x;history[ch]=history[16384u+ch];
        history[8192u+ch]=mixed[ch];history[16384u+ch]=mixed[8192u+ch];`:
        variable?'history[id.x]=mixed[(positions[1]-3u)*8192u+id.x];':'history[id.x]=mixed['+(width-3)*8192+'u+id.x];'}
    }`;
  const qk=d.qkNorm.replace('let b=group.x*128u;','let b=group.y*8192u+group.x*128u;');
  const rec=(variable?'@group(0) @binding(7) var<uniform> positions:vec4u;\n':'')+
    d.recurrent.slice(0,d.recurrent.indexOf('let decay=gates[head]'))+`
    var column:array<f32,128>;
    for(var i=0u;i<128u;i++){column[i]=state[base+i*128u];}
    for(var t=0u;t<${variable?'positions[1]':width+'u'};t++){
      let decay=gates[t*64u+head];let beta=gates[t*64u+32u+head];
      let ix=t*4096u+head*128u+lane;let off=t*8192u;
      var sum=0f;
      for(var i=0u;i<128u;i++){
        column[i]*=decay;sum=fma(cv[off+2048u+kh+i],column[i],sum);
      }
      let delta=(cv[off+4096u+head*128u+lane]-sum)*beta;var o=0f;
      for(var i=0u;i<128u;i++){
        column[i]=fma(cv[off+2048u+kh+i],delta,column[i]);o=fma(cv[off+kh+i],column[i],o);
      }
      vals[lane]=o;workgroupBarrier();
      if(lane==0u){var s=0f;for(var i=0u;i<128u;i++){s=separateMadd(vals[i],vals[i],s);}
        factor=normfactor(s,128f,${Math.fround(epsilon).toExponential(9)}f);}
      workgroupBarrier();
      result[ix]=((o*factor)*gain[lane])*silu[bitcast<u32>(z[ix])>>16u];
      workgroupBarrier();
    }
    for(var i=0u;i<128u;i++){state[base+i*128u]=column[i];}
  }`;
  return {bulkConv:conv,history,bulkQK:qk,bulkDecay:coalescedDecay(d.decay),bulkRecurrent:rec};
}

// All keys for the block are written first. Each query sees only its own
// causal prefix, including when it shares a dispatch with later positions.
export function bulkAttention(d,width) {
  const trigs=code=>code.replaceAll('trig[lane]','trig[group.y*64u+lane]')
      .replaceAll('trig[32u+lane]','trig[group.y*64u+32u+lane]');
  const prepareQ=trigs(d.prepareQ).replace('let b=group.x*512u;', 'let b=group.y*8192u+group.x*512u;');
  const prepareKV=trigs(d.prepareKV).replace('let b=group.x*256u;', 'let b=group.y*1024u+group.x*256u;')
      .replaceAll('position[0]','position[group.y*64u]');
  const scores=d.scores.replaceAll('position[0]','position[id.z*64u]')
      .replaceAll('qg[head*512u','qg[id.z*8192u+head*512u')
      .replace('scores[head*',`scores[id.z*(arrayLength(&scores)/${width}u)+head*`);
  const softmax=d.softmax.replaceAll('position[0]','position[group.y*64u]')
      .replace('let b=group.x*len;',`let b=group.y*(arrayLength(&s)/${width}u)+group.x*len;`);
  const attend=d.attend.replaceAll('position[0]','position[group.y*64u]')
      .replace('s[head*len+t]',`s[group.y*(arrayLength(&s)/${width}u)+head*len+t]`)
      .replace('let g=head*512u','let g=group.y*8192u+head*512u')
      .replace('let o=head*256u','let o=group.y*4096u+head*256u');
  return {batchQ:prepareQ,batchKV:prepareKV,batchScores:scores,batchSoftmax:softmax,batchAttend:attend};
}
