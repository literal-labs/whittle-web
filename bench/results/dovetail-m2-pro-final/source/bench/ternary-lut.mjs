// Four ternary weights have 81 possible patterns. A byte indexes the exact
// four-input sum for all four prompt rows. Two biased sums share a uint32:
// accumulating 32 entries stays below 32768 in each 16-bit lane.
const packedPatterns=Array.from({length:81},(_,code)=>{
  let word=0;
  for(let j=0;j<4;j++){const trit=code%3;code=Math.floor(code/3);word|=(trit===2?255:trit)<<(8*j);}
  return (word>>>0)+'u';
}).join(',');
const shape='struct Shape {width:u32,rows:u32,offset:u32,stride:u32};\n';
export const packPatterns=shape+`
@group(0) @binding(0) var<storage,read> masks:array<vec2u>;
@group(0) @binding(1) var<storage,read_write> codes:array<u32>;
@group(0) @binding(2) var<uniform> shape:Shape;
@compute @workgroup_size(128) fn main(@builtin(global_invocation_id) id:vec3u){
 let row=id.y;let word=id.x;if(word>=shape.width*2u){return;}
 let masks4=masks[row*shape.width+word/2u];var result=0u;
 for(var j=0u;j<4u;j++){var c=0u;var power=1u;
   for(var i=0u;i<4u;i++){let b=(word%2u)*16u+j*4u+i;
     let p=(masks4.x>>b)&1u;let n=(masks4.y>>b)&1u;
     c+=power*((p+2u*n)%3u);power*=3u;}
   result|=c<<(8u*j);
 }
 codes[word*shape.rows+row]=result;
}`;
export const buildTable=shape+`
@group(0) @binding(0) var<storage,read> activation:array<u32>;
@group(0) @binding(1) var<storage,read_write> table:array<vec2u>;
@group(0) @binding(2) var<uniform> shape:Shape;
const patterns=array<u32,81>(`+packedPatterns+`);
@compute @workgroup_size(128) fn main(@builtin(global_invocation_id) id:vec3u){
 let columns=shape.width*8u;let k=id.x/81u;if(k>=columns){return;}
 let w=patterns[id.x%81u];let off=id.y*4u*columns+k;
 let a=u32(512+dot4I8Packed(activation[off],w));let b=u32(512+dot4I8Packed(activation[off+columns],w));
 let c=u32(512+dot4I8Packed(activation[off+2u*columns],w));let d=u32(512+dot4I8Packed(activation[off+3u*columns],w));
 table[id.y*columns*81u+id.x]=vec2u(a|(b<<16u),c|(d<<16u));
}`;

export function lookupGemm(rows=1,tile=16){
 const rs=Array.from({length:rows},(_,i)=>i);
 return shape+`
@group(0) @binding(0) var<storage,read> table:array<vec2u>;
@group(0) @binding(1) var<storage,read> codes:array<u32>;
@group(0) @binding(2) var<storage,read> levels:array<u32>;
@group(0) @binding(3) var<storage,read_write> output:array<i32>;
@group(0) @binding(4) var<uniform> shape:Shape;
var<workgroup> lut:array<vec2u,${tile*81}>;
@compute @workgroup_size(128) fn main(@builtin(workgroup_id) g:vec3u,@builtin(local_invocation_index) lane:u32){
 let groupK=shape.width*8u;
 ${rs.map(r=>`let row${r}=min((g.x*${rows}u+${r}u)*128u+lane,shape.rows-1u);var sum${r}=vec4i(0);`).join('\n')}
 for(var block=0u;block<shape.width/4u;block++){
   ${rs.map(r=>'var partial'+r+'=vec2u(0);').join('\n')}
   for(var base=0u;base<32u;base+=${tile}u){
     let start=(g.y*groupK+block*32u+base)*81u;
     for(var i=lane;i<${tile*81}u;i+=128u){lut[i]=table[start+i];}
     workgroupBarrier();
     for(var j=0u;j<${tile/4}u;j++){
       ${rs.map(r=>`let word${r}=codes[(block*8u+base/4u+j)*shape.rows+row${r}];
         ${Array.from({length:4},(_,i)=>`partial${r}+=lut[(j*4u+${i}u)*81u+((word${r}>>${i*8}u)&255u)];`).join('\n')}`).join('\n')}
     }
     workgroupBarrier();
   }
   ${rs.map(r=>`let ix${r}=row${r}*shape.width/4u+block;
     let level${r}=i32((levels[ix${r}/4u]>>((ix${r}%4u)*8u))&255u);
     let part${r}=partial${r};
     sum${r}+=(vec4i(i32(part${r}.x&65535u),i32(part${r}.x>>16u),i32(part${r}.y&65535u),i32(part${r}.y>>16u))-vec4i(16384))*level${r};`).join('\n')}
 }
 ${rs.map(r=>`if((g.x*${rows}u+${r}u)*128u+lane<shape.rows){
   for(var i=0u;i<4u;i++){output[(g.y*4u+i)*shape.stride+shape.offset+row${r}]=sum${r}[i];}
 }`).join('\n')}
}`;
}
