// At a fixed FP32 exponent every accumulator lies on the same integer grid.
// The rounded increment from adding a square depends only on its low bit
// (ties-to-even). Simulate both parities in parallel for each contiguous chunk.
// Reevaluate chunks crossing a binade on the serial path. This reproduces the
// scalar FP32 accumulation order, including cases near a rounding boundary.
export function orderedSum(input, size) {
 return `
var<workgroup> estimate:array<f32,256>;
var<workgroup> exponent:array<u32,256>;
var<workgroup> evenInc:array<u32,256>;
var<workgroup> oddInc:array<u32,256>;
fn sumSquares(lane:u32)->f32 {
  let length=${size};let span=(length+255u)/256u;
  let start=lane*span;let end=min(start+span,length);
  var subtotal=0f;
  for(var j=start;j<end;j++){let v=${input}[j];subtotal=fma(v,v,subtotal);}
  estimate[lane]=subtotal;workgroupBarrier();
  for(var dist=1u;dist<256u;dist*=2u){
    var sum=estimate[lane];
    if(lane>=dist){sum+=estimate[lane-dist];}
    workgroupBarrier();estimate[lane]=sum;workgroupBarrier();
  }
  var prefix=0f;if(lane>0u){prefix=estimate[lane-1u];}
  let e=bitcast<u32>(prefix)&0x7f800000u;
  var even=bitcast<f32>(e);var odd=bitcast<f32>(e+1u);
  for(var j=start;j<end;j++){let v=${input}[j];even=fma(v,v,even);odd=fma(v,v,odd);}
  exponent[lane]=e;evenInc[lane]=bitcast<u32>(even)-e;oddInc[lane]=bitcast<u32>(odd)-e-1u;
  workgroupBarrier();
  var result=0f;
  if(lane==0u){
    for(var i=0u;i<256u;i++){
      let bits=bitcast<u32>(result);let predicted=exponent[i];
      let next=bits+select(evenInc[i],oddInc[i],(bits&1u)==1u);
      if(predicted!=0u && (bits&0x7f800000u)==predicted && (next&0x7f800000u)==predicted){
        result=bitcast<f32>(next);
      } else {
        for(var j=i*span;j<min((i+1u)*span,length);j++){let v=${input}[j];result=fma(v,v,result);}
      }
    }
  }
  return result;
}`;
}

// A segment at a fixed exponent maps each incoming parity to a rounded
// increment. These two-entry maps compose associatively inside a binade.
// First combine 32 adjacent segments, then replay only groups that cross a
// boundary. Each accepted group is exactly the ordered native accumulation.
export function subgroupOrderedSum(input,size) {
 return `
var<workgroup> subtotals:array<f32,8>;
var<workgroup> exponents:array<u32,256>;
var<workgroup> increments:array<vec2u,256>;
var<workgroup> groupExponents:array<u32,8>;
var<workgroup> groupIncrements:array<vec2u,8>;
fn sumSquares(lane:u32,sg:u32,sl:u32)->f32{
  let length=${size};let span=(length+255u)/256u;let logical=sg*32u+sl;
  let start=logical*span;let end=min(start+span,length);var sub=0f;
  for(var j=start;j<end;j++){let v=${input}[j];sub=fma(v,v,sub);}
  var prefix=subgroupExclusiveAdd(sub);let groupTotal=subgroupAdd(sub);
  if(sl==0u){subtotals[sg]=groupTotal;}workgroupBarrier();
  for(var i=0u;i<sg;i++){prefix+=subtotals[i];}
  let e=bitcast<u32>(prefix)&0x7f800000u;
  var even=bitcast<f32>(e);var odd=bitcast<f32>(e+1u);
  for(var j=start;j<end;j++){let v=${input}[j];even=fma(v,v,even);odd=fma(v,v,odd);}
  let cap=vec2u(0x800000u);
  var inc=min(vec2u(bitcast<u32>(even)-e,bitcast<u32>(odd)-e-1u),cap);
  exponents[logical]=e;increments[logical]=inc;
  let same=subgroupAll(e==subgroupBroadcastFirst(e));
  for(var distance=1u;distance<32u;distance*=2u){
    let right=subgroupShuffleXor(inc,distance);
    inc=min(cap,inc+vec2u(right[inc.x&1u],right[(inc.y+1u)&1u]));
  }
  if(sl==0u){groupExponents[sg]=select(0u,e,same);groupIncrements[sg]=inc;}
  workgroupBarrier();var sum=0f;
  if(lane==0u){
    for(var g=0u;g<8u;g++){
      var bits=bitcast<u32>(sum);let expected=groupExponents[g];
      let jump=groupIncrements[g][bits&1u];
      if(expected!=0u && (bits&0x7f800000u)==expected && (bits&0x7fffffu)+jump<0x800000u){
        sum=bitcast<f32>(bits+jump);continue;
      }
      for(var k=g*32u;k<(g+1u)*32u;k++){
        bits=bitcast<u32>(sum);let exp=exponents[k];let step=increments[k][bits&1u];
        if(exp!=0u && (bits&0x7f800000u)==exp && (bits&0x7fffffu)+step<0x800000u){
          sum=bitcast<f32>(bits+step);
        }else{
          for(var j=k*span;j<min((k+1u)*span,length);j++){let v=${input}[j];sum=fma(v,v,sum);}
        }
      }
    }
  }
  return sum;
}`;
}
