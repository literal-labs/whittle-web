import {ResidentSession} from '../kernels/resident.mjs';
import {Session} from '../src/runtime/forward.mjs';
import {greedy} from '../src/runtime/inference.mjs';

export async function diagnose(model,options={}) {
  const ids=options.ids??[1,513,279,4252];
  const gpu=new ResidentSession({...model,traceState:!!options.layers},ids.length+1),cpu=new Session({...model,kernels:null,wasmModule:null});
  const names=gpu.trunk.marks.map(m=>m[1]).filter(name=>!options.layers || options.layers.includes(Number(name.split('.')[1])));
  const rows=[];
  try{
    for(const id of ids){
      gpu.trace=new Map(names.map(n=>[n,null]));cpu.trace=new Map(gpu.trace);
      const expected=greedy(await cpu.eval(id)),actual=await gpu.eval(id);
      const errors={};
      for(const name of names){
        const a=cpu.trace.get(name),b=gpu.trace.get(name);
        if(!a || !b)continue;
        let changed=0,delta=0,sum=0,norm=0,first;const byQuarter=[0,0,0,0];
        for(let i=0;i<a.length;i++){
          if(a[i]!==b[i]){changed++;byQuarter[Math.floor(4*i/a.length)]++;first??={i,expected:a[i],actual:b[i]};}
          delta=Math.max(delta,Math.abs(a[i]-b[i]));sum+=(a[i]-b[i])**2;norm+=a[i]**2;
        }
        if(changed) errors[name]={changed,delta,first,byQuarter,relativeL2:Math.sqrt(sum/(norm||1))};
      }
      rows.push({id,expected,actual,errors});
    }
  }finally{gpu.dispose();}
  return rows;
}
