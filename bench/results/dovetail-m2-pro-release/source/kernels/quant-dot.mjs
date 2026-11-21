// Integer projection schedules for a 32-lane WebGPU subgroup. R output rows
// share each activation load, M prompt tokens share each packed weight load.
export function subgroupDot({rows=2,tokens=1,packed=false,twosComplement=false,prebiased=false,scaleOutput=true,kLanes=32}) {
  const weights=Array.from({length:256},(_,code)=>{
    let word=0;
    for(let i=0;i<4;i++){
      const w=((code>>i)&1)-((code>>(i+4))&1);
      word|=(w&255)<<(8*i);
    }
    return (word>>>0)+'u';
  });
  const js=Array.from({length:tokens},(_,i)=>i),rs=Array.from({length:rows},(_,i)=>i);
  const load=js.map(j=>`let i${j}=2u*((g.y*${tokens}u+${j}u)*shape.width+c);
    let a${j}=code[i${j}];let b${j}=code[i${j}+1u];`).join('\n');
  const chunk=packed?`
const packedWeights=array<u32,256>(${weights.join(',')});
fn dotChunk(w:vec2u,a:vec4u,b:vec4u)->i32 {
  var total=0i;
  ${Array.from({length:8},(_,i)=>`total+=dot4I8Packed(${i<4?'a':'b'}[${i%4}],packedWeights[((w.x>>${4*i}u)&15u)|(((w.y>>${4*i}u)&15u)<<4u)]);`).join('\n')}
  return total;
}`:twosComplement?`
fn dotChunk(w:vec2u,a:vec4u,b:vec4u)->i32{
  let activeMask=vec4u(${prebiased?'w.x':'w.x|w.y'});let negative=vec4u(w.y);
  let low=vec4i(countOneBits((a^negative)&activeMask));
  let high=vec4i(countOneBits((b^negative)&activeMask));
  return dot(low,vec4i(1,2,4,8))+dot(high,vec4i(16,32,64,-128))${prebiased?'':'+i32(countOneBits(w.y))'};
}`:`
fn dotChunk(w:vec2u,a:vec4u,b:vec4u)->i32 {
  let swap=(w.x^w.y)&a.x; let p=w.x^swap;let n=w.y^swap;
  let low=vec4i(countOneBits(a&vec4u(p)))-vec4i(countOneBits(a&vec4u(n)));
  let high=vec4i(countOneBits(b&vec4u(p)))-vec4i(countOneBits(b&vec4u(n)));
  return dot(low,vec4i(0,1,2,4))+dot(high,vec4i(8,16,32,64));
}`;
  return `enable subgroups;
struct Shape {width:u32,rows:u32,offset:u32,stride:u32};
@group(0) @binding(0) var<storage,read> code:array<vec4u>;
@group(0) @binding(1) var<storage,read> masks:array<vec2u>;
@group(0) @binding(2) var<storage,read> levels:array<u32>;
@group(0) @binding(3) var<storage,read_write> result:array<${scaleOutput?'f32':'i32'}>;
@group(0) @binding(4) var<uniform> shape:Shape;
${prebiased?'@group(0) @binding(7) var<storage,read> biases:array<i32>;':''}
${scaleOutput?`@group(0) @binding(5) var<storage,read> units:array<f32>;
@group(0) @binding(6) var<storage,read> scales:array<f32>;
fn bf(x:f32)->f32 { let u=bitcast<u32>(x);return bitcast<f32>((u+0x7fffu+((u>>16u)&1u))&0xffff0000u);}`:''}
${chunk}
@compute @workgroup_size(128)
fn main(@builtin(workgroup_id) g:vec3u,@builtin(subgroup_id) sg:u32,@builtin(subgroup_invocation_id) lane:u32){
 let first=((g.x*4u+sg)*${32/kLanes}u+lane/${kLanes}u)*${rows}u;
 ${rs.map(r=>'let r'+r+'=min(first+'+r+'u,shape.rows-1u);').join('\n')}
 ${rs.flatMap(r=>js.map(j=>'var s'+r+'_'+j+'=0i;')).join('\n')}
 for(var c=lane%${kLanes}u;c<shape.width;c+=${kLanes}u){
   ${load}
   ${rs.map(r=>`let off${r}=r${r}*shape.width+c;let w${r}=masks[off${r}];
     let level${r}=i32((levels[off${r}>>4u]>>(((off${r}>>2u)&3u)*8u))&255u);
     ${js.map(j=>`s${r}_${j}+=level${r}*dotChunk(w${r},a${j},b${j});`).join('\n')}`).join('\n')}
 }
 ${rs.flatMap(r=>js.map(j=>`${kLanes===32?'let total'+r+'_'+j+'=subgroupAdd(s'+r+'_'+j+');':
   'var total'+r+'_'+j+'=s'+r+'_'+j+';'+Array.from({length:Math.log2(kLanes)},(_,i)=>
   'total'+r+'_'+j+'+=subgroupShuffleXor(total'+r+'_'+j+','+(1<<i)+'u);').join('')}
 if(lane%${kLanes}u==0u && first+${r}u<shape.rows){
   let m=g.y*${tokens}u+${j}u;let ix=shape.offset+r${r};
   let corrected=total${r}_${j}${prebiased?'+biases[r'+r+']':''};
   result[m*shape.stride+ix]=${scaleOutput?`bf((f32(corrected)*units[m])*scales[ix])`:'corrected'};
 }`)).join('\n')}
}`;
}
