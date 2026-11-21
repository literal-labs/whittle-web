// Correct a hardware quotient using the residual of its rounded FP32 product.
// bitcast neighbour distances preserve IEEE ties at the BF16 and int8 boundaries.
export const precision = `
fn divide(a:f32,b:f32)->f32 {
  let mag=abs(a); let denom=abs(b);var approx=mag/denom;
  for(var i=0u;i<3u;i++){
  let bits=bitcast<u32>(approx);
  if(bits==0u || bits>=0x7f800000u){return a/b;}
  let remainder=fma(-approx,denom,mag);
  let neighbour=bitcast<f32>(select(bits-1u,bits+1u,remainder>0f));
  let distance=abs(neighbour-approx)*denom;
  let twice=2f*abs(remainder);
  let fixed=select(approx,neighbour,twice>distance || (twice==distance && (bits&1u)==1u));
  if(fixed==approx){break;}approx=fixed;
  }
  return select(approx,-approx,(bitcast<u32>(a)^bitcast<u32>(b))>>31u==1u);
}
fn root(a:f32)->f32 {
  var r=sqrt(a);for(var i=0u;i<3u;i++){let bits=bitcast<u32>(r);
  if(bits==0u){return r;}
  let rem=fma(-r,r,a);
  let n=bitcast<f32>(select(bits-1u,bits+1u,rem>0f));
  let halfway=abs(n-r)*r;
  let next=select(r,n,abs(rem)>halfway || (abs(rem)==halfway && (bits&1u)==1u));
  if(next==r){break;}r=next;
  }return r;
}
`;

// Reduce to a small interval around a tabulated power of two. The low table
// residual survives until the final FMA, which rounds the FP32 exponential.
const literal=x=>Math.fround(x).toExponential(13)+'f';
const table=(fn,count)=>Array.from({length:count},(_,i)=>{
  const v=fn(i),hi=Math.fround(v);
  return 'vec2f('+literal(hi)+','+literal(v-hi)+')';
}).join(',');
const divisions=128;
const step=Math.log(2)/divisions;
export const transcendental = precision+`
const powTable=array<vec2f,${divisions}>(${table(i=>2**(i/divisions),divisions)});
const logTable=array<vec2f,1153>(${table(i=>Math.log1p(2**(-9+(i>>7))*(1+(i%128)/128)),1153)});
fn ex(x:f32)->f32 {
  if(x < -87f){return exp(x);}if(x>87f){return exp(x);}
  let n=i32(round(x*${literal(1/step)}));
  let k=n>>7u;let tab=powTable[u32(n)&127u];
  let rem=fma(f32(n),-${literal(step)},x);
  let r=fma(f32(n),${literal(Math.fround(step)-step)},rem);
  let rlow=fma(f32(n),${literal(Math.fround(step)-step)},rem-r);
  let poly=fma(r,fma(r,fma(r,1f/120f,1f/24f),1f/6f),0.5f);
  let rough=fma(tab.x,fma(r*r,poly,r),tab.x);
  let coarse=bitcast<f32>(bitcast<u32>(rough)&0xfffffffcu);
  let err=fma(tab.x,r,tab.x-coarse);
  let correction=fma(tab.x,fma(r*r,poly,rlow),fma(tab.y,r,tab.y));
  return (coarse+clamp(err+correction,-0.01f,0.01f))*bitcast<f32>(u32(k+127)<<23u);
}
fn logOnePlus(x:f32)->f32 {
  if(x<0.001953125f){
    let p=fma(x,fma(x,fma(x,0.2f,-0.25f),1f/3f),-0.5f);
    return fma(x*x,p,x);
  }
  let snapped=(bitcast<u32>(x)+0x8000u)&0xffff0000u;
  let n=(snapped-0x3b000000u)>>16u;let c=bitcast<f32>(snapped);
  let denom=1f+c;let dx=x-c;let d=divide(dx,denom);
  let low=divide(fma(-d,denom,dx),denom);
  let t=logTable[n];
  let poly=fma(d,fma(d,fma(d,0.2f,-0.25f),1f/3f),-0.5f);
  let nonlinear=d*d*poly;
  let rough=t.x+(d+nonlinear);let a=bitcast<f32>(bitcast<u32>(rough)&0xfffffffcu);
  let ulp=bitcast<f32>((bitcast<u32>(a)&0x7f800000u)-(23u<<23u));
  let scale=2f/ulp;let scaled=d*scale;let whole=i32(scaled);
  let base=i32(round((t.x-a)*scale))+whole;
  let tail=fma(low,1f/(1f+d),t.y)*scale+nonlinear*scale;
  let fraction=i32(round(fract(abs(scaled))*1048576f))*select(1i,-1i,scaled<0f);
  let residual=base*1048576i+fraction+i32(round(tail*1048576f));
  let correction=f32(residual)/2097152f;
  return fma(ulp,clamp(correction,-16f,16f),a);
}
`;

// The native CPU vectorizes several reductions as FP32 products followed by
// ordered addition. Keep the product observable before the add in Metal codegen.
export const separateMultiplyAdd=`
fn separateMadd(a:f32,b:f32,c:f32)->f32 {
  return clamp(a*b,-3.402823466e38f,3.402823466e38f)+c;
}`;

export function nativeTranscendentals(source,binding) {
  return `@group(0) @binding(${binding}) var<storage,read> corrections:array<u32>;
fn fixedUlp(x:f32,result:f32,start:u32)->f32 {
  let key=bitcast<u32>(x);let page=start+(key>>16u);
  let inputBits=key&65535u;var a=corrections[page];let end=corrections[page+1u];var b=end;
  while(a<b){let middle=(a+b)>>1u;if((corrections[middle]>>2u)<inputBits){a=middle+1u;}else{b=middle;}}
  if(a<end && (corrections[a]>>2u)==inputBits){
    let bits=bitcast<u32>(result);let delta=((corrections[a]-bits+2u)&3u)-2u;
    return bitcast<f32>(bits+delta);
  }
  return result;
}
fn ex(x:f32)->f32 {return fixedUlp(x,wideExp(x),0u);}
fn logOnePlus(x:f32)->f32 {return fixedUlp(x,wideLog(x),65537u);}
`+source.replace('fn ex(','fn wideExp(').replace('fn logOnePlus(','fn wideLog(');
}
