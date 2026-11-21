// Compare vectors before and after each projection without transferring a native
// model or logits into the page. A separate native run supplies the fingerprints.
import {ResidentSession} from '../kernels/resident.mjs';

function fingerprint(row) {
  const bits=new Uint32Array(row.buffer,row.byteOffset,row.length);
  let hash=2166136261;
  for(const v of bits)hash=Math.imul(hash^v,16777619);
  return hash>>>0;
}

export async function compareNativeTrace(model,{ids,promptLength,expected,partitions=[]}) {
  const rows=[];
  for(const sizes of partitions){
    if(!model.variablePrompt || !sizes.every(n=>Number.isInteger(n) && n>=1 && n<=model.promptBatch.width) ||
       sizes.reduce((sum,n)=>sum+n,0)!==ids.length)throw Error('Invalid variable-width trace partition');
  }
  for(const schedule of [false,true,...partitions]){
    const batched=!!schedule;
    if(batched && !model.promptBatch)continue;
    const session=new ResidentSession(model,ids.length+1);
    const names=Object.keys(expected[0]);
    const first={},counts={};
    try{
      for(let pos=0,block=0;pos<ids.length;block++){
        const widths=batched?(model.promptSizes??[model.promptBatch]).map(b=>b.width):[];
        const width=Array.isArray(schedule)?schedule[block]:(widths.find(n=>pos+n<=promptLength)??1);
        session.trace=new Map(names.map(k=>[k,null]));
        if(width===1)await session.eval(ids[pos],false);
        else await session.evalBlock(ids.slice(pos,pos+width),false);
        for(let t=0;t<width;t++)for(const name of names){
          const value=session.trace.get(name);
          if(!value)throw Error('Missing GPU trace for '+name);
          const size=value.length/width,h=fingerprint(value.subarray(t*size,(t+1)*size));
          if(h!==expected[pos+t][name]){
            const kind=name.split('.').at(-1);
            counts[kind]=(counts[kind]??0)+1;
            first[kind]??={position:pos+t,tensor:name,native:expected[pos+t][name],browser:h};
          }
        }
        pos+=width;
      }
      rows.push({batched,positions:ids.length,fingerprints:ids.length*names.length,
        ...(Array.isArray(schedule)?{partition:schedule}:{}),first,counts});
    }finally{session.dispose();}
  }
  return rows;
}
