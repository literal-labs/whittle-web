// Expand each ternary mask group once. This representation trades four times
// the weight traffic for direct packed int8 dots during matrix-matrix prefill.
export const expandInt8=`
struct Shape {width:u32,rows:u32,offset:u32,stride:u32};
@group(0) @binding(0) var<storage,read> masks:array<vec2u>;
@group(0) @binding(1) var<storage,read> levels:array<u32>;
@group(0) @binding(2) var<storage,read_write> output:array<u32>;
@group(0) @binding(3) var<uniform> shape:Shape;
fn spread(x:u32)->u32{return ((x&15u)*0x204081u)&0x01010101u;}
@compute @workgroup_size(128) fn main(@builtin(global_invocation_id) id:vec3u){
 let c=id.x;let row=id.y;if(c>=shape.width){return;}
 let i=row*shape.width+c;let w=masks[i];let v=(levels[i/16u]>>(((i/4u)%4u)*8u))&255u;
 for(var j=0u;j<8u;j++){let shift=4u*j;output[i*8u+j]=(spread(w.x>>shift)*v)|(spread(w.y>>shift)*(256u-v));}
}`;
export function int8Gemm({kLanes=8,tokens=4,rows=1}){
 const ts=Array.from({length:tokens},(_,i)=>i),rs=Array.from({length:rows},(_,i)=>i);
 return `enable subgroups;
struct Shape {width:u32,rows:u32,offset:u32,stride:u32};
@group(0) @binding(0) var<storage,read> act:array<vec4u>;
@group(0) @binding(1) var<storage,read> weight:array<vec4u>;
@group(0) @binding(3) var<storage,read_write> output:array<i32>;
@group(0) @binding(4) var<uniform> shape:Shape;
fn dp(a:vec4u,b:vec4u)->i32{return dot4I8Packed(a.x,b.x)+dot4I8Packed(a.y,b.y)+dot4I8Packed(a.z,b.z)+dot4I8Packed(a.w,b.w);}
@compute @workgroup_size(128) fn main(@builtin(workgroup_id) g:vec3u,@builtin(subgroup_id) sg:u32,@builtin(subgroup_invocation_id) lane:u32){
 let base=((g.x*4u+sg)*${32/kLanes}u+lane/${kLanes}u)*${rows}u;
 let stride=shape.width*2u;
 ${rs.flatMap(r=>ts.map(t=>'var sum'+r+'_'+t+'=0i;')).join('\n')}
 for(var q=lane%${kLanes}u;q<stride;q+=${kLanes}u){
  ${ts.map(t=>`let a${t}=act[(g.y*${tokens}u+${t}u)*stride+q];`).join('\n')}
  ${rs.map(r=>`let w${r}=weight[min(base+${r}u,shape.rows-1u)*stride+q];`+
    ts.map(t=>`sum${r}_${t}+=dp(a${t},w${r});`).join('\n')).join('\n')}
 }
 ${rs.flatMap(r=>ts.map(t=>{
  const x='sum'+r+'_'+t;
  const reduce=kLanes===32?x+'=subgroupAdd('+x+');':Array.from({length:Math.log2(kLanes)},(_,i)=>x+'+=subgroupShuffleXor('+x+','+(1<<i)+'u);').join('\n');
  return reduce+`if(lane%${kLanes}u==0u && base+${r}u<shape.rows){output[(g.y*${tokens}u+${t}u)*shape.stride+shape.offset+base+${r}u]=${x};}`;
 })).join('\n')}
}`;
}
