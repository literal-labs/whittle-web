// Compare close engine designs on the four natural workloads in alternating
// order. Each profile excludes its own warm-up and then times three fresh chats.
import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {createReadStream} from 'node:fs';
import {access,mkdir,readFile,rename,writeFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {parseArgs} from 'node:util';
import assert from 'node:assert/strict';
import {compareReports} from './compare.mjs';

const {values}=parseArgs({options:{
  model:{type:'string'},out:{type:'string'},a:{type:'string'},b:{type:'string'},headless:{type:'boolean',default:false}
}});
const {a,b}=values;
if(!values.model || !values.out || !a || !b || a===b)throw Error('Supply --model, --out and distinct --a and --b engine names.');
const root=fileURLToPath(new URL('../',import.meta.url)),out=resolve(values.out),model=resolve(values.model);
await mkdir(out,{recursive:true});
const hasher=createHash('sha256');
for await(const chunk of createReadStream(model))hasher.update(chunk);
const sha256=hasher.digest('hex');
const archive=JSON.parse(await readFile(join(root,'bench/fixtures/ios.json'),'utf8'));
const jobs=archive.jobs.filter(job=>job.kind==='generation');
const core=new Map(),rows=[],totals=new Map([a,b].map(engine=>[engine,{tokens:0,decodeMs:0,completionMs:0}]));
async function report(engine,workload){
  const tag=engine===a?'a':'b',path=join(out,tag+'-'+workload+'.json');
  let present=true;
  try{await access(path);}catch(e){if(e.code!=='ENOENT')throw e;present=false;}
  if(!present){
    const args=[join(root,'tools/benchmark.mjs'),'--model',model,'--engine',engine,'--suite',workload,'--mode','warm','--out',path];
    if(values.headless)args.push('--headless');
    const child=spawn(process.execPath,args,{stdio:'inherit'});
    const stop=()=>child.kill('SIGTERM');
    process.once('SIGTERM',stop);process.once('SIGINT',stop);
    try{
      const code=await new Promise((ok,no)=>{child.once('error',no);child.once('exit',ok);});
      if(code!==0)throw Error(engine+' '+workload+' exited with '+code);
    }finally{process.off('SIGTERM',stop);process.off('SIGINT',stop);}
  }
  const d=JSON.parse(await readFile(path,'utf8'));
  assert.equal(d.checkpoint.sha256,sha256);
  assert.equal(d.load.engine,engine);assert.equal(d.automation.headless,values.headless);
  assert.equal(d.suite,workload);assert.equal(d.samples.length,4);
  assert(d.samples.every(s=>s.nativeCpuParity==='pass' && s.inputParity==='pass'));
  for(const [name,hash] of Object.entries(d.sourceHashes)){
    if(core.has(name))assert.equal(core.get(name),hash,'Changed source '+name);
    core.set(name,hash);
  }
  for(const s of d.samples.filter(s=>!s.warmup)){
    const sum=totals.get(engine);
    sum.tokens+=s.tokens.length;sum.decodeMs+=s.decodeMs;sum.completionMs+=s.completionMs;
  }
  return d;
}
for(const [index,job] of jobs.entries()){
  const order=index%2?[b,a]:[a,b],reports=new Map();
  for(const engine of order)reports.set(engine,await report(engine,job.name));
  const pair=compareReports(reports.get(a),reports.get(b)).results[0];
  assert.equal(pair.outputsAgree,true,'Different greedy continuations on '+job.name);
  rows.push({name:job.name,order,...pair});
}
const summary=Object.fromEntries([...totals].map(([engine,s])=>[engine,{...s,tokenWeightedDecodeTps:1000*s.tokens/s.decodeMs}]));
assert.equal(summary[a].tokens,summary[b].tokens);
const fastestCompletion=summary[a].completionMs<=summary[b].completionMs?a:b;
const document={engines:[a,b],checkpoint:JSON.parse(await readFile(join(out,'a-'+jobs[0].name+'.json'),'utf8')).checkpoint,
  fastestCompletion,selectionMetric:'Summed end-to-end completion time over the same twelve native-exact replies',summary,rows};
const path=join(out,'comparison.json');await writeFile(path+'.tmp',JSON.stringify(document,null,2)+'\n');await rename(path+'.tmp',path);
console.log(JSON.stringify({fastestCompletion,summary},null,2));
