import {orderedSum,subgroupOrderedSum} from './ordered-sum.mjs';
import {precision,transcendental,separateMultiplyAdd,nativeTranscendentals} from './precision.mjs';
// Specialized to the validated Qwen3.5-9B tensor dimensions.
const gid='@builtin(global_invocation_id) id:vec3u';
const local='@builtin(workgroup_id) group:vec3u,@builtin(local_invocation_index) lane:u32';
function buffers(spec) {
  return spec.split(' ').map((s,i)=>{
    const [label,kind='f32']=s.replace('!','').split(':');
    return '@group(0) @binding('+i+') var<storage,'+(s.includes('!')?'read_write':'read')+'> '+label+':array<'+kind+'>;';
  }).join('\n');
}
const sq=precision+`fn normfactor(s:f32,n:f32,eps:f32)->f32{return divide(1f,root(s/n+eps));}`;
export function decoderShaders(eps,fastSum=false,native=false,parallelAttention=false,{tiledKeys=false,subgroupRms=false}={}) {
 const epsilon=Number(eps).toExponential(9)+'f';
 const scan=subgroupRms?subgroupOrderedSum:orderedSum;
 const groupArgs=subgroupRms?',@builtin(subgroup_id) sg:u32,@builtin(subgroup_invocation_id) sl:u32':'';
 const shaders={
 norm:buffers('x w y!')+sq+(fastSum ? scan('x','4096u') : '')+`
 var<workgroup> factor:f32;
 @compute @workgroup_size(256) fn main(${local}${groupArgs}){
   ${fastSum ? 'let sum=sumSquares(lane'+(subgroupRms?',sg,sl':'')+');if(lane==0u){factor=normfactor(sum,4096f,'+epsilon+');}' :
    'if(lane==0u){var sum=0f;for(var i=0u;i<4096u;i++){sum=fma(x[i],x[i],sum);}factor=normfactor(sum,4096f,'+epsilon+');}'}
   workgroupBarrier();
   for(var i=lane;i<4096u;i+=256u){y[i]=(x[i]*factor)*w[i];}
 }`,
 residual:buffers('x! dx')+`@compute @workgroup_size(128) fn main(${gid}){x[id.x]+=dx[id.x];}`,
 conv:buffers('mixed taps history! outvec!')+transcendental+`@compute @workgroup_size(128) fn main(${gid}){
   let i=id.x;let n=8192u;
   let h0=history[i];let h1=history[n+i];let h2=history[2u*n+i];let a=mixed[i];
   var s=fma(h0,taps[4u*i],0f);s=fma(h1,taps[4u*i+1u],s);s=fma(h2,taps[4u*i+2u],s);s=fma(a,taps[4u*i+3u],s);
   outvec[i]=divide(s,1f+ex(-s));history[i]=h1;history[n+i]=h2;history[2u*n+i]=a;
 }`,
 qkNorm:buffers('cv!')+precision+`
 var<workgroup> qs:f32;var<workgroup> ks:f32;
 @compute @workgroup_size(128) fn main(${local}){
   let b=group.x*128u;
   if(lane==0u){var q=0f;var k=0f;
     for(var i=0u;i<128u;i++){let qv=cv[b+i];let kv=cv[2048u+b+i];q=fma(qv,qv,q);k=fma(kv,kv,k);}
     qs=divide(1f,root(q+1e-6f));ks=divide(1f,root(k+1e-6f));
   }
   workgroupBarrier();storageBarrier();
   cv[b+lane]=(cv[b+lane]*qs)*0.0883883461356163f;cv[2048u+b+lane]*=ks;
 }`,
 decay:buffers('h wa wb alog bias gates!')+transcendental+`
 @compute @workgroup_size(32) fn main(${gid}){
   let head=id.x;var a=0f;var b=0f;
   for(var i=0u;i<4096u;i++){let v=h[i];a=fma(v,wa[head*4096u+i],a);b=fma(v,wb[head*4096u+i],b);}
   let x=a+bias[head];let v=ex(-abs(x));let sp=max(x,0f)+logOnePlus(v);
   gates[head]=ex(-ex(alog[head])*sp);gates[32u+head]=divide(1f,1f+ex(-b));
 }`,
 recurrent:buffers('cv z gates gain state! result! silu')+sq+`
 var<workgroup> vals:array<f32,128>;var<workgroup> factor:f32;
 @compute @workgroup_size(128) fn main(${local}){
   let head=group.x;let kh=(head/2u)*128u;let base=head*16384u+lane;
   let decay=gates[head];let beta=gates[32u+head];let ix=head*128u+lane;
   var sum=0f;
   for(var i=0u;i<128u;i++){let a=base+i*128u;let v=state[a]*decay;state[a]=v;sum=fma(cv[2048u+kh+i],v,sum);}
   let d=(cv[4096u+ix]-sum)*beta;
   var o=0f;
   for(var i=0u;i<128u;i++){let a=base+i*128u;let v=fma(cv[2048u+kh+i],d,state[a]);state[a]=v;o=fma(cv[kh+i],v,o);}
   vals[lane]=o;workgroupBarrier();
   if(lane==0u){var s=0f;for(var i=0u;i<128u;i++){s=fma(vals[i],vals[i],s);}factor=normfactor(s,128f,${epsilon});}
   workgroupBarrier();
   let gate=z[ix];result[ix]=((o*factor)*gain[lane])*silu[bitcast<u32>(gate)>>16u];
 }`,
 prepareQ:headPrep(false,epsilon),
 prepareKV:headPrep(true,epsilon,tiledKeys),
 scores:buffers('qg keys:u32 position:u32 scores!')+`
 @compute @workgroup_size(32) fn main(${gid}){
   let t=id.x;let head=id.y;if(t>position[0]){return;}
   let base=${tiledKeys?'((t/32u)*4u+head/4u)*4096u+t%32u':'t*512u+(head/4u)*128u'};var sum=0f;
   for(var j=0u;j<128u;j++){let kv=unpack2x16float(keys[base+${tiledKeys?'j*32u':'j'}]);
     sum=fma(qg[head*512u+2u*j],kv.x,sum);sum=fma(qg[head*512u+2u*j+1u],kv.y,sum);}
   scores[head*(position[0]+1u)+t]=sum/16f;
 }`,
 softmax:buffers('s! position:u32')+transcendental+`
 @compute @workgroup_size(16) fn main(${gid}){
   let len=position[0]+1u;let b=id.x*len;var top=s[b];
   for(var i=1u;i<len;i++){top=max(top,s[b+i]);}
   var sum=0f;for(var i=0u;i<len;i++){let e=ex(s[b+i]-top);s[b+i]=e;sum+=e;}
   for(var i=0u;i<len;i++){s[b+i]=divide(s[b+i],sum);}
 }`,
 attend:buffers('qg vals:u32 s position:u32 ctx!')+transcendental+`
 @compute @workgroup_size(128) fn main(${local}){
   let head=group.x;let len=position[0]+1u;var pair=vec2f(0f);
   for(var t=0u;t<len;t++){let v=unpack2x16float(vals[t*512u+(head/4u)*128u+lane]);
     pair=fma(v,vec2f(s[head*len+t]),pair);}
   let g=head*512u+256u+2u*lane;let o=head*256u+2u*lane;
   ctx[o]=pair.x*divide(1f,1f+ex(-qg[g]));ctx[o+1u]=pair.y*divide(1f,1f+ex(-qg[g+1u]));
 }`,
 plane:buffers('scores! rows delta')+`
 @compute @workgroup_size(128) fn main(${gid}){if(id.x<arrayLength(&rows)){
   let i=u32(rows[id.x]);let v=bitcast<u32>(scores[i]+delta[id.x]);scores[i]=bitcast<f32>((v+0x7fffu+((v>>16u)&1u))&0xffff0000u);}}
 `,
 argmax:buffers('scores ids!:u32')+`
 var<workgroup> best:array<f32,128>;var<workgroup> chosen:array<u32,128>;
 @compute @workgroup_size(128) fn main(${local}){
   var score=-3.4028234e38f;var index=0xffffffffu;
   let start=group.x*1024u+lane;
   for(var i=start;i<min((group.x+1u)*1024u,arrayLength(&scores));i+=128u){if(scores[i]>score){score=scores[i];index=i;}}
   best[lane]=score;chosen[lane]=index;workgroupBarrier();
   for(var step=64u;step>0u;step/=2u){if(lane<step){let t=lane+step;
     if(best[t]>best[lane] || (best[t]==best[lane] && chosen[t]<chosen[lane])){best[lane]=best[t];chosen[lane]=chosen[t];}}
     workgroupBarrier();}
   if(lane==0u){ids[group.x]=chosen[0];}
 }`,
 selectId:buffers('scores ids:u32 token!:u32')+`@compute @workgroup_size(1) fn main(){
   var best=ids[0];for(var i=1u;i<arrayLength(&ids);i++){let j=ids[i];if(scores[j]>scores[best]){best=j;}}token[0]=best;
 }`,
 };
 if(parallelAttention){
   shaders.softmax=buffers('s! position:u32')+transcendental+`
   var<workgroup> maxima:array<f32,128>;var<workgroup> total:f32;
   @compute @workgroup_size(128) fn main(${local}){
     let len=position[0]+1u;let b=group.x*len;
     var top=-3.402823466e38f;
     for(var i=lane;i<len;i+=128u){top=max(top,s[b+i]);}
     maxima[lane]=top;workgroupBarrier();
     for(var stride=64u;stride>0u;stride>>=1u){
       if(lane<stride){maxima[lane]=max(maxima[lane],maxima[lane+stride]);}
       workgroupBarrier();
     }
     let peak=maxima[0];
     for(var i=lane;i<len;i+=128u){s[b+i]=ex(s[b+i]-peak);}
     storageBarrier();workgroupBarrier();
     if(lane==0u){var sum=0f;for(var i=0u;i<len;i++){sum+=s[b+i];}total=sum;}
     workgroupBarrier();storageBarrier();
     for(var i=lane;i<len;i+=128u){s[b+i]=divide(s[b+i],total);}
   }`;
 }
 if(native){
   shaders.qkNorm=shaders.qkNorm.replace('(cv[b+lane]*qs)*','clamp(cv[b+lane]*qs,-1f,1f)*');
   for(const name of ['norm','prepareQ','prepareKV','scores'])
     shaders[name]=separateMultiplyAdd+shaders[name].replaceAll('=fma(v,v,','=separateMadd(v,v,')
       .replace('=fma(x[i],x[i],','=separateMadd(x[i],x[i],').replaceAll('sum=fma(qg','sum=separateMadd(qg');
   shaders.recurrent=separateMultiplyAdd+shaders.recurrent.replace('s=fma(vals[i],vals[i],s)','s=separateMadd(vals[i],vals[i],s)');
   shaders.decay=separateMultiplyAdd+shaders.decay.replaceAll('=fma(v,w','=separateMadd(v,w');
   for(const name of ['prepareQ','prepareKV'])shaders[name]=shaders[name].replace('fma(x,s,y*c)','fma(y,c,x*s)');
   for(const [name,binding] of Object.entries({conv:4,decay:6,softmax:2,attend:5}))
     shaders[name]=nativeTranscendentals(shaders[name],binding);
 }
 return shaders;
}

function headPrep(kv,epsilon,tiledKeys=false){
 const decl=kv?'data weight trig position:u32 value keys!:u32 vals!:u32':'data! weight trig';
 const stride=kv?'256u':'512u';
 const write=kv?`let dest=position[0]*512u+group.x*128u+lane;
 keys[${tiledKeys?'((position[0]/32u)*4u+group.x)*4096u+lane*32u+position[0]%32u':'dest'}]=pack2x16float(vec2f(row[2u*lane],row[2u*lane+1u]));
 vals[dest]=pack2x16float(vec2f(value[b+2u*lane],value[b+2u*lane+1u]));`:
 'data[b+lane]=row[lane];data[b+128u+lane]=row[lane+128u];';
 return buffers(decl)+sq+`
 var<workgroup> row:array<f32,256>;var<workgroup> factor:f32;
 @compute @workgroup_size(128) fn main(${local}){
   let b=group.x*${stride};
   if(lane==0u){var s=0f;for(var i=0u;i<256u;i++){let v=data[b+i];s=fma(v,v,s);}factor=normfactor(s,256f,${epsilon});}
   workgroupBarrier();
   row[lane]=(data[b+lane]*factor)*weight[lane];row[128u+lane]=(data[b+128u+lane]*factor)*weight[128u+lane];
   workgroupBarrier();
   if(lane<32u){let x=row[lane];let y=row[lane+32u];let c=trig[lane];let s=trig[32u+lane];
     row[lane]=fma(x,c,-(y*s));row[lane+32u]=fma(x,s,y*c);}
   workgroupBarrier();
   ${write}
 }`;
}
