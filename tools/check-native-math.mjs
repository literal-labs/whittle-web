// Replay actual native projection outputs. Differences at their next input isolate
// the surrounding arithmetic from differences in earlier matrix multiplications.
import {openAsBlob,readFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {gunzipSync} from 'node:zlib';
import {parseNativeMath} from '../kernels/native-math.mjs';
import {Session} from '../src/runtime/forward.mjs';
import {readHeader} from '../src/runtime/model.mjs';
const [path,sequence='248045,846,198,7985']=process.argv.slice(2).filter(x=>x!=='--reference');
const ids=sequence.split(',').map(Number),raw=readFileSync(path),entries=new Map();
let off=0;
while(off<raw.length){
  const next=raw.indexOf(10,off);
  const [pos,layer,key,length]=raw.toString('ascii',off,next).split(' ');
  off=next+1;
  const n=Number(length)*4,buf=raw.buffer.slice(raw.byteOffset+off,raw.byteOffset+off+n);
  entries.set(pos+'.blk.'+layer+'.'+key,new Float32Array(buf));off+=n;
}
const file=await openAsBlob(homedir()+'/whittle-bench/models/whittle-9b.whittlebin');
const {config,tensors}=await readHeader(file),floats=new Map(), emb=tensors.get('token_embd.weight');
for(const [name,t] of tensors){
  if(t.dtype==='f32' && !name.startsWith('tokenizer.') && !name.startsWith('mtp.') && !name.endsWith('.wscale')){
    floats.set(name,new Float32Array(await file.slice(t.offset,t.offset+t.nbytes).arrayBuffer()));
  }
}
const errors={};
let pos=0;
const model={config,floats,async embedding(id){
  const at=emb.offset+id*8192,row=new Uint16Array(await file.slice(at,at+8192).arrayBuffer());
  return new Float32Array(Uint32Array.from(row,v=>v<<16).buffer);
},project(name,input){
  const key=pos+'.'+name,expected=entries.get(key+'.in');
  if(!expected)throw Error('Missing '+key);
  let n=0,max=0;
  for(let i=0;i<input.length;i++)if(input[i]!==expected[i]){
    n++;max=Math.max(max,Math.abs(input[i]-expected[i]));
  }
  if(n)errors[key]={n,max};
  return entries.get(key+'.out').slice();
}};
if(!process.argv.includes('--reference')){
  model.nativeMath=parseNativeMath(gunzipSync(readFileSync(new URL('../kernels/native-math.bin.gz',import.meta.url))));
  config.rms_norm_eps=Math.fround(config.rms_norm_eps);
}
const session=new Session(model);
for(const id of ids){await session.eval(id,false);pos++;}
console.log(JSON.stringify(errors));
