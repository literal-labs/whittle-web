// Reuse a prior continuation only as a draft. Every delivered token is selected
// by the current target model, including at mismatches, EOS and the reply limit.
export class SuffixDraft {
  constructor(ids) {
    this.ids=[];this.ends=new Map();
    for(const id of ids)this.add(id);
  }
  key(a,b){return a*262144+b;}
  add(id){
    const n=this.ids.length;
    if(n>=2){
      const key=this.key(this.ids[n-2],this.ids[n-1]);
      let matches=this.ends.get(key);if(!matches)this.ends.set(key,matches=[]);
      matches.push(n);
    }
    this.ids.push(id);
  }
  next(count,minMatch=3) {
    const xs=this.ids,n=xs.length;if(n<4)return null;
    const candidates=this.ends.get(this.key(xs[n-2],xs[n-1]));
    if(!candidates)return null;
    let best=0,index=0;
    for(let c=candidates.length-1;c>=0;c--){
      const end=candidates[c];if(end+count>n)continue;
      let len=2;
      while(len<12 && len<end && xs[end-len-1]===xs[n-len-1])len++;
      if(len>best){best=len;index=end;if(best===12)break;}
    }
    return best>=minMatch?xs.slice(index,index+count):null;
  }
}

export const historySnapshots=`
@group(0) @binding(0) var<storage,read> mixed:array<f32>;
@group(0) @binding(1) var<storage,read> history:array<f32>;
@group(0) @binding(2) var<storage,read_write> snapshots:array<f32>;
@compute @workgroup_size(128)
fn main(@builtin(global_invocation_id) id:vec3u){
  let ch=id.x%8192u;let col=id.x/8192u;let step=id.y;
  let t=i32(step+col)-2;
  if(t<0){snapshots[step*24576u+id.x]=history[u32(t+3)*8192u+ch];}
  else{snapshots[step*24576u+id.x]=mixed[u32(t)*8192u+ch];}
}`;

export function recurrentSnapshots(code,width=4){
  return '@group(0) @binding(7) var<storage,read_write> snapshots:array<f32>;\n'+code.replace('vals[lane]=o;',`
    if(t<${width-1}u){for(var i=0u;i<128u;i++){let a=base+i*128u;snapshots[t*524288u+a]=column[i];}}
    vals[lane]=o;`);
}
