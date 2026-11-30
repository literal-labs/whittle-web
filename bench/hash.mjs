// SHA-256 over bounded slices. A full Whittle 9B checkpoint exceeds ArrayBuffer limits.
const primes = [];
for (let n=2; primes.length<64; n++) {
  if (primes.every(p=>n%p!==0)) primes.push(n);
}
const K = Uint32Array.from(primes, p=>(Math.cbrt(p)%1)*2**32);
const initial = Uint32Array.from(primes.slice(0,8), p=>(Math.sqrt(p)%1)*2**32);
const rotate = (x,b)=>(x>>>b)|(x<<(32-b));
function blocks(state, bytes) {
  const data = new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  const w = new Uint32Array(64);
  for (let off=0;off<bytes.length;off+=64) {
    for(let i=0;i<16;i++) w[i]=data.getUint32(off+i*4);
    for(let i=16;i<64;i++) {
      const x=w[i-15], y=w[i-2];
      w[i]=w[i-16]+(rotate(x,7)^rotate(x,18)^(x>>>3))+w[i-7]+(rotate(y,17)^rotate(y,19)^(y>>>10));
    }
    let a=state[0],b=state[1],c=state[2],d=state[3],e=state[4],f=state[5],g=state[6],h=state[7];
    for(let i=0;i<64;i++) {
      const t1=(h+(rotate(e,6)^rotate(e,11)^rotate(e,25))+((e&f)^(~e&g))+K[i]+w[i])|0;
      const t2=((rotate(a,2)^rotate(a,13)^rotate(a,22))+((a&b)^(a&c)^(b&c)))|0;
      h=g; g=f; f=e; e=(d+t1)|0; d=c; c=b; b=a; a=(t1+t2)|0;
    }
    state[0]+=a; state[1]+=b; state[2]+=c; state[3]+=d;
    state[4]+=e; state[5]+=f; state[6]+=g; state[7]+=h;
  }
}
export async function fileSha256(file, progress=()=>{}) {
  const state=initial.slice(), size=4*1024**2;
  let offset=0;
  while(offset+size<=file.size) {
    blocks(state,new Uint8Array(await file.slice(offset,offset+size).arrayBuffer()));
    offset+=size;
    progress(offset/file.size);
  }
  const tail=new Uint8Array(await file.slice(offset).arrayBuffer());
  const pad=new Uint8Array(Math.ceil((tail.length+9)/64)*64);
  pad.set(tail); pad[tail.length]=128;
  new DataView(pad.buffer).setBigUint64(pad.length-8,BigInt(file.size)*8n);
  blocks(state,pad);
  return Array.from(state,x=>x.toString(16).padStart(8,'0')).join('');
}
