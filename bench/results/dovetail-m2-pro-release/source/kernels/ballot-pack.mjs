import {precision} from './precision.mjs';

// A subgroup quantizes 32 independent channels. Its hardware ballots directly
// produce the eight bit planes consumed by the ternary projection.
export function ballotPack(width=0,twosComplement=false) {
  const rows=width!==0;
  return 'enable subgroups;\n'+precision+`
  @group(0) @binding(2) var<storage,read> rotated:array<f32>;
  @group(0) @binding(3) var<storage,read> units:array<f32>;
  @group(0) @binding(4) var<storage,read_write> bits:array<u32>;
  @compute @workgroup_size(128)
  fn main(@builtin(workgroup_id) group:vec3u,@builtin(subgroup_id) sg:u32,@builtin(subgroup_invocation_id) lane:u32){
    let chunk=group.x*4u+sg;
    let index=${rows?'group.y*'+width+'u+':''}chunk*32u+lane;
    let x=rotated[index];let unit=units[${rows?'group.y':'0u'}];
    var v=x/unit;let rough=abs(v);
    // Integer bins are much wider than the GPU quotient error. Refine only
    // quotients near a half-integer where the rounded FP32 value can change q.
    if(rough<127.01f && abs(fract(rough)-0.5f)<0.001f){v=divide(x,unit);}
    let a=abs(v);
    let base=floor(a);let f=a-base;
    let q=min(127u,u32(base)+select(0u,1u,f>0.5f || (f==0.5f && (u32(base)&1u)==1u)));
    ${twosComplement?'let signed=bitcast<u32>(select(i32(q),-i32(q),v<0f));':''}
    let planes=array<u32,8>(${twosComplement?'':'subgroupBallot(v<0f).x,'}
      ${Array.from({length:twosComplement?8:7},(_,i)=>'subgroupBallot(( '+
        (twosComplement?'signed':'q')+'&'+(1<<i)+'u)!=0u).x').join(',')});
    if(lane<8u){bits[${rows?'group.y*'+(width/4)+'u+':''}chunk*8u+lane]=planes[lane];}
  }`;
}
