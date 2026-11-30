// Record whittle-engine's sampler on the cases in sampler-cases.mjs, as
// bench/fixtures/sampler.json, for check-sampler.mjs:
//   node tools/native-sampler.mjs --engine path/to/whittle-engine
import {execFileSync,spawnSync} from 'node:child_process';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {parseArgs} from 'node:util';
import {samplerCases} from './sampler-cases.mjs';

const {values:opt}=parseArgs({options:{engine:{type:'string'}}});
if(!opt.engine){console.error('Pass --engine with the path to a whittle-engine checkout.');process.exit(2);}
const engine=resolve(opt.engine),root=new URL('../',import.meta.url).pathname;
const revision=execFileSync('git',['-C',engine,'rev-parse','HEAD'],{encoding:'utf8'}).trim();
const tmp=await mkdtemp(join(tmpdir(),'whittle-sampler-'));
try{
  const binary=join(tmp,'native-sampler');
  execFileSync('cc',['-O2','-std=c11','-DWHITTLE_NO_METAL','-I',engine,join(root,'tools/native_sampler.c'),
    join(engine,'whittle_engine.c'),join(engine,'whittle_bpe.c'),'-lm','-o',binary],{stdio:'inherit'});
  const cases=samplerCases();
  const input=cases.map(c=>{
    const s=c.settings;
    return [c.scores.length,s.temperature,s.top_p,s.top_k,s.min_p,s.presence_penalty,s.repetition_penalty,c.seed,c.draws,c.seen.length]
      .join(' ')+'\n'+Array.from(c.scores,String).join(' ')+'\n'+c.seen.join(' ')+'\n';
  }).join('');
  const run=spawnSync(binary,{input,encoding:'utf8',maxBuffer:1<<26});
  if(run.status!==0)throw Error('native sampler failed: '+run.stderr);
  const results=run.stdout.trim().split('\n').map(line=>JSON.parse(line));
  if(results.length!==cases.length)throw Error('Expected '+cases.length+' results');
  const fixture={engineRevision:revision,cases:cases.map((c,i)=>({name:c.name,...results[i]}))};
  await writeFile(join(root,'bench/fixtures/sampler.json'),JSON.stringify(fixture)+'\n');
  console.log('Recorded '+cases.length+' sampler cases from whittle-engine '+revision.slice(0,7));
}finally{await rm(tmp,{recursive:true,force:true});}
