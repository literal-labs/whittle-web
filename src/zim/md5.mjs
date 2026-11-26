// Streaming MD5 (RFC 1321) for the optional ZIM checksum check. Web Crypto has no MD5, and the
// check covers the whole archive, so the input arrives in chunks.
const S=[7,12,17,22,7,12,17,22,7,12,17,22,7,12,17,22,5,9,14,20,5,9,14,20,5,9,14,20,5,9,14,20,
  4,11,16,23,4,11,16,23,4,11,16,23,4,11,16,23,6,10,15,21,6,10,15,21,6,10,15,21,6,10,15,21];
const K=Int32Array.from({length:64},(_,i)=>Math.floor(Math.abs(Math.sin(i+1))*2**32)|0);

export class Md5{
  constructor(){this.state=Int32Array.of(0x67452301,0xefcdab89|0,0x98badcfe|0,0x10325476);this.buffer=new Uint8Array(64);this.used=0;this.length=0;this.words=new Int32Array(16);}
  block(bytes,at){
    const w=this.words;
    for(let i=0;i<16;i++)w[i]=bytes[at+i*4]|bytes[at+i*4+1]<<8|bytes[at+i*4+2]<<16|bytes[at+i*4+3]<<24;
    let [a,b,c,d]=this.state;
    for(let i=0;i<64;i++){
      let f,g;
      if(i<16){f=b&c|~b&d;g=i;}
      else if(i<32){f=d&b|~d&c;g=(5*i+1)&15;}
      else if(i<48){f=b^c^d;g=(3*i+5)&15;}
      else{f=c^(b|~d);g=(7*i)&15;}
      const t=d;d=c;c=b;
      const x=(a+f+K[i]+w[g])|0;
      b=(b+(x<<S[i]|x>>>(32-S[i])))|0;a=t;
    }
    const s=this.state;s[0]+=a;s[1]+=b;s[2]+=c;s[3]+=d;
  }
  update(bytes){
    let at=0;this.length+=bytes.length;
    if(this.used){
      const take=Math.min(64-this.used,bytes.length);
      this.buffer.set(bytes.subarray(0,take),this.used);this.used+=take;at=take;
      if(this.used<64)return this;
      this.block(this.buffer,0);this.used=0;
    }
    for(;at+64<=bytes.length;at+=64)this.block(bytes,at);
    this.buffer.set(bytes.subarray(at),0);this.used=bytes.length-at;
    return this;
  }
  digest(){
    const bits=this.length*8,pad=new Uint8Array((this.used<56?56:120)-this.used+8);
    pad[0]=0x80;
    const end=pad.length-8;
    for(let i=0;i<8;i++)pad[end+i]=Math.floor(bits/2**(8*i))&0xff;
    this.update(pad);
    const out=new Uint8Array(16);
    for(let i=0;i<16;i++)out[i]=this.state[i>>2]>>>(8*(i&3))&0xff;
    return out;
  }
}
export const hex=bytes=>Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('');
