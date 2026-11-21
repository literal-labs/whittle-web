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
