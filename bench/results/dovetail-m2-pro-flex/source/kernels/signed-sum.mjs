// Within a single FP32 binade, round-to-nearest increments depend on the
// incoming mantissa's parity. A bound on every intermediate sum lets this
// parallel scan prove when it can skip a 16-element ordered dot segment.
export const orderedGateDot=`
var<workgroup> scratch:array<u32,4096>;
fn gateWeight(useB:bool,index:u32)->f32{
 if(useB){return wb[index];}return wa[index];
}
fn orderedGateDot(row:u32,head:u32,useB:bool,lane:u32,sg:u32,sl:u32)->f32{
 let weights=head*4096u;let first=lane*16u;
 for(var i=lane;i<4096u;i+=256u){scratch[i]=bitcast<u32>(h[row+i]*gateWeight(useB,weights+i));}
 workgroupBarrier();
 var terms:array<f32,16>;var subtotal=0f;
 for(var j=0u;j<16u;j++){terms[j]=bitcast<f32>(scratch[first+j]);subtotal+=terms[j];}
 workgroupBarrier();
 var prefix=subgroupExclusiveAdd(subtotal);let groupTotal=subgroupAdd(subtotal);
 if(sl==0u){scratch[sg]=bitcast<u32>(groupTotal);}workgroupBarrier();
 for(var i=0u;i<sg;i++){prefix+=bitcast<f32>(scratch[i]);}
 workgroupBarrier();
 let estimate=bitcast<u32>(prefix);let signbit=estimate&0x80000000u;let exponent=estimate&0x7f800000u;
 let middle=exponent|0x400000u;var even=bitcast<f32>(middle);var odd=bitcast<f32>(middle+1u);
 var valid=exponent!=0u && exponent!=0x7f800000u;var lo=0i;var hi=0i;
 for(var j=0u;j<16u;j++){
   let v=bitcast<f32>(bitcast<u32>(terms[j])^signbit);even+=v;odd+=v;
   let a=bitcast<u32>(even);let b=bitcast<u32>(odd);
   valid=valid && (a&0xff800000u)==exponent && (b&0xff800000u)==exponent;
   let da=i32(a)-i32(middle);let db=i32(b)-i32(middle+1u);
   lo=min(lo,min(da,db));hi=max(hi,max(da,db));
 }
 scratch[lane]=select(0x7fc00000u,signbit|exponent,valid);
 scratch[256u+lane]=bitcast<u32>(even)-middle;
 scratch[512u+lane]=bitcast<u32>(odd)-middle-1u;
 scratch[768u+lane]=bitcast<u32>(lo);
 scratch[1024u+lane]=bitcast<u32>(hi);
 workgroupBarrier();
 var result=0f;
 if(lane==0u){
   for(var block=0u;block<256u;block++){
     let bits=bitcast<u32>(result);let m=i32(bits&0x7fffffu);
     if((bits&0xff800000u)==scratch[block] && m+bitcast<i32>(scratch[768u+block])>0i &&
        m+bitcast<i32>(scratch[1024u+block])<0x7fffffi){
       let increment=scratch[256u+(bits&1u)*256u+block];
       result=bitcast<f32>(bits+increment);
     }else{
       for(var j=0u;j<16u;j++){let ix=block*16u+j;
         result+=clamp(h[row+ix]*gateWeight(useB,weights+ix),-3.402823466e38f,3.402823466e38f);}
     }
   }
 }
 workgroupBarrier();return result;
}`;
