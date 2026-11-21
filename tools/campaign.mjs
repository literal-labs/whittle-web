// Run a frozen candidate and starting engine serially on the same GPU. Keeping
// reference reports per workload lets a multi-hour run resume between workloads.
import {execFile,spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {rmSync} from 'node:fs';
import {mkdir,mkdtemp,open,readFile,writeFile,rename,readdir,rm,stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {resolve,join,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {parseArgs,promisify} from 'node:util';
import {setTimeout as delay} from 'node:timers/promises';
import {compareReports} from './compare.mjs';
import {csvReport,summarize} from '../bench/report.mjs';
import {nativeRandomIds} from '../bench/workloads.mjs';

const {values:o}=parseArgs({options:{model:{type:'string'},out:{type:'string'},'native-engine':{type:'string'},
  'candidate-only':{type:'boolean',default:false},'reference-directory':{type:'string'},follow:{type:'boolean',default:false},
  diagnostics:{type:'boolean',default:false},candidate:{type:'string',default:'auto'},headless:{type:'boolean',default:false}}});
if(!o.model||!o.out)throw Error('Supply --model CHECKPOINT and --out DIRECTORY. Pass --headless for GPU throughput without a physical display.');
if(o.follow && !o['reference-directory'])throw Error('--follow requires --reference-directory');
const root=fileURLToPath(new URL('../',import.meta.url)),out=resolve(o.out),frozen=join(out,'source');
const config={model:resolve(o.model),candidate:o.candidate,headless:o.headless,nativeEngine:o['native-engine']&&resolve(o['native-engine'])};
async function json(path){return JSON.parse(await readFile(path,'utf8'));}
async function exists(path){try{await stat(path);return true;}catch(e){if(e.code==='ENOENT')return false;throw e;}}
async function save(path,body){await writeFile(path+'.tmp',body);await rename(path+'.tmp',path);}
await mkdir(out,{recursive:true});
const manifest=join(out,'campaign.json');
if(await exists(manifest)){
  const prior=await json(manifest);
  if(JSON.stringify(config)!==JSON.stringify(prior.config))throw Error('This directory belongs to a different campaign.');
  for(const [rel,digest] of Object.entries(prior.sources)){
    const bytes=await readFile(join(frozen,rel));
    if(createHash('sha256').update(bytes).digest('hex')!==digest)throw Error('Frozen source changed: '+rel);
  }
}else{
  if((await readdir(out)).length)throw Error('Choose an empty directory for a new campaign.');
  const sources={};
  async function copy(rel){
    const bytes=await readFile(join(root,rel)),target=join(frozen,rel);
    await mkdir(dirname(target),{recursive:true});await writeFile(target,bytes);
    sources[rel]=createHash('sha256').update(bytes).digest('hex');
  }
  for(const dir of ['','assets','kernels','bench','bench/fixtures']){
    for(const entry of await readdir(join(root,dir),{withFileTypes:true})){
      if(entry.isFile()&&/\.(mjs|js|json|html|css|svg|png|woff2|wasm|gz)$/.test(entry.name))await copy(join(dir,entry.name));
    }
  }
  for(const rel of ['tools/campaign.mjs','tools/benchmark.mjs','tools/chat-check.mjs','tools/interactive-chat-check.mjs','tools/check-chat-tools.mjs','tools/serve.py','tools/compare.mjs','tools/compare-chat.mjs','tools/interleave.mjs','tools/verify-compact.mjs',
    'tools/native-synthetic.c','tools/native-synthetic.py','tools/host-observer.m','assets/marked-LICENSE.txt','assets/openzim-LICENSE.txt','assets/pdfjs-LICENSE.txt','assets/fflate-LICENSE.txt','LICENSE','NOTICE'])await copy(rel);
  await save(manifest,JSON.stringify({config,created:new Date().toISOString(),sources},null,2)+'\n');
}
const archive=await json(join(frozen,'bench/fixtures/ios.json'));
const workloads=['counting',...archive.jobs.map(j=>j.name)];
const candidatePath=join(out,'candidate.json');
const hostPath=join(out,'host-observations.jsonl');
const needsReference=!o['candidate-only'] && !o['reference-directory'] &&
  (await Promise.all(workloads.map(name=>exists(join(out,'reference-'+name+'.json'))))).some(complete=>!complete);
const needsDiagnostics=o.diagnostics && (await Promise.all(['ordinary-chat-reference.json','ordinary-chat.json',
  'text-paint-reference.json','text-paint-candidate.json','stage-profile.json'].map(name=>exists(join(out,name))))).some(complete=>!complete);
if(process.platform==='darwin' && (!await exists(candidatePath) || needsReference || needsDiagnostics)){
  const scratch=await mkdtemp(join(tmpdir(),'whittle-thermal-'));
  try{
    const binary=join(scratch,'observe'),saved=join(frozen,'tools/host-observer.m');
    const source=await exists(saved)?saved:join(root,'tools/host-observer.m');
    await promisify(execFile)('cc',['-O2','-fobjc-arc','-framework','Foundation','-framework','IOKit',source,'-o',binary]);
    const log=await open(hostPath,'a');
    try{
      const observer=spawn(binary,[String(process.pid)],{stdio:['ignore',log.fd,'ignore']});
      await new Promise((ok,no)=>{observer.once('spawn',ok);observer.once('error',no);});
      observer.unref();
      // macOS can still be loading the executable after spawn returns.
      process.once('exit',()=>{
        observer.kill();
        rmSync(scratch,{recursive:true,force:true});
      });
      observer.once('exit',(code,signal)=>{
        if(code!==0 || signal)console.warn('Host observer stopped early:',signal??code);
      });
    }finally{await log.close();}
  }catch(error){
    await rm(scratch,{recursive:true,force:true});
    console.warn('Host thermal observations unavailable:',error.message);
  }
}
const hasHostSamples=await exists(hostPath);
async function runBenchmark(engine,options,path,allowParityMismatch=false){
  if(await exists(path))return;
  const args=[join(frozen,'tools/benchmark.mjs'),'--model',config.model,'--engine',engine,...options,'--out',path];
  if(config.headless)args.push('--headless');
  const child=spawn(process.execPath,args,{stdio:'inherit'}),stop=()=>child.kill('SIGTERM');
  process.once('SIGTERM',stop);process.once('SIGINT',stop);
  let code;
  try{
    code=await new Promise((ok,no)=>{child.once('error',no);child.once('exit',ok);});
  }finally{process.off('SIGTERM',stop);process.off('SIGINT',stop);}
  if(code!==0 && !(code===2 && allowParityMismatch))throw Error(engine+' '+options.join(' ')+' exited with '+code);
}
async function measure(engine,suite,path){
  await runBenchmark(engine,['--suite',suite,'--mode','warm'],path,engine==='reference');
  const d=await json(path);
  const names=suite==='all'?workloads:[suite];
  if(d.incomplete||d.mode!=='warm'||d.load.profile||(engine==='reference' && d.load.engine!=='reference')||d.samples.length!==4*names.length||
      names.some(n=>d.samples.filter(s=>s.name===n&&!s.warmup).length!==3))throw Error('Incomplete report '+path);
  if(engine!=='reference' && d.samples.some(s=>s.parity.startsWith('mismatch')))throw Error('Candidate failed native parity.');
  return d;
}
const candidate=await measure(config.candidate,'all',candidatePath);
if(o.diagnostics){
  for(const paint of [false,true]){
    const flags=paint?['--qa','--paint']:['--qa'];
    const reference=join(out,paint?'text-paint-reference.json':'ordinary-chat-reference.json');
    const selected=join(out,paint?'text-paint-candidate.json':'ordinary-chat.json');
    await runBenchmark('reference',flags,reference);
    await runBenchmark(config.candidate,flags,selected);
    await promisify(execFile)(process.execPath,[join(frozen,'tools/compare-chat.mjs'),reference,selected,
      join(out,paint?'text-paint-comparison.json':'ordinary-chat-comparison.json')]);
  }
  await runBenchmark(config.candidate,['--profile','--suite','counting,ttft128,profile-decode','--mode','single'],join(out,'stage-profile.json'));
}
const candidateSummary=summarize(candidate.samples);
await save(join(out,'candidate.csv'),csvReport(candidate));
const results=[];
const referenceSetup=[];
const generation=candidate.samples.filter(s=>!s.warmup && s.kind==='generation');
const referenceGeneration=[];
const analysisSources=Object.fromEntries(await Promise.all(['tools/campaign.mjs','tools/compare.mjs','bench/report.mjs'].map(async name=>[
  name,createHash('sha256').update(await readFile(join(root,name))).digest('hex')
])));
let ordinaryChat,stageProfile,textPaint,foregroundChat;
const nativeChecks={};
for(const s of candidate.samples.filter(s=>s.nativeCpuParity)){
  if(nativeChecks[s.name]!=='mismatch')nativeChecks[s.name]=s.nativeCpuParity==='pass'?'pass':'mismatch';
}
const countingFixture=join(frozen,'bench/fixtures/counting.json');
const supplementalCounting=join(out,'native-counting.json');
for(const path of [countingFixture,supplementalCounting]){
  if(!await exists(path))continue;
  const native=await json(path);
  if(native.modelSha256!==candidate.checkpoint.sha256)continue;
  const correct=candidate.samples.filter(s=>s.name==='counting').every(s=>
    s.promptTokens===native.inputIds.length && JSON.stringify(s.tokens)===JSON.stringify(native.outputIds));
  nativeChecks.counting=correct?'pass':'mismatch';
  break;
}
const parityPath=join(out,'native-parity.json');
if(Object.keys(nativeChecks).length)await save(parityPath,JSON.stringify(nativeChecks,null,2)+'\n');
let syntheticLink=await exists(join(frozen,'bench/fixtures/dovetail-synthetic.json'))?'source/bench/fixtures/dovetail-synthetic.json':null;
function generationComparison(){
  const names=[...new Set(referenceGeneration.map(s=>s.name))];
  if(!names.length)return null;
  function totals(rows){
    const tokens=rows.reduce((n,s)=>n+s.generatedTokens,0);
    const decodeMs=rows.reduce((n,s)=>n+s.decodeMs,0);
    const completionMs=rows.reduce((n,s)=>n+s.completionMs,0);
    return {runs:rows.length,tokens,decodeMs,completionMs,tokenWeightedDecodeTps:1000*tokens/decodeMs};
  }
  const pair=workloads=>({workloads,reference:totals(referenceGeneration.filter(s=>workloads.includes(s.name))),
    candidate:totals(generation.filter(s=>workloads.includes(s.name)))});
  const observed=pair(names);
  const matching=names.filter(name=>results.some(r=>r.name===name && r.outputsAgree));
  if(!matching.length)return {observed,matched:null};
  const matched=pair(matching);
  matched.completionSpeedup=matched.reference.completionMs/matched.candidate.completionMs;
  matched.decodeSpeedup=matched.candidate.tokenWeightedDecodeTps/matched.reference.tokenWeightedDecodeTps;
  return {observed,matched};
}
function render(aggregates){
  const metric=(group,k,scale=1)=>group?.metrics[k]?(group.metrics[k].median/scale).toFixed(2):'—';
  const dual=(r,c,k,scale=1)=>metric(r,k,scale)+' / '+metric(c,k,scale);
  const size=x=>(x/(1024**3)).toFixed(2)+' GiB';
  const activeBytes=Math.max(...candidate.samples.map(s=>s.memory?.gpuOwnedBytes??0));
  const [accepted,proposed]=['accepted','drafted'].map(k=>generation.reduce((n,s)=>n+(s.speculation?.[k]??0),0));
  const lines=['# Whittle browser benchmark','',
    candidate.chrome+' · '+candidate.gpu[0].deviceString+' · '+candidate.checkpoint.name+'.','',
    'Each cell shows the starting engine followed by '+candidate.load.engine+'. Values are medians of three measured runs after one excluded warm-up. Raw reports include each sample, minimum and maximum, token IDs, source hashes and hardware.','',
    'Completed '+results.length+' of '+workloads.length+' starting-engine workloads. The candidate delivered '+candidate.generationAggregate.tokens.toLocaleString()+
      ' generation tokens at '+candidate.generationAggregate.tokenWeightedDecodeTps.toFixed(2)+' tok/s, weighted by token count.'+
      (proposed?' The target accepted '+accepted.toLocaleString()+' of '+proposed.toLocaleString()+' proposed tokens.':''),'',
    'Loading in a fresh Chrome profile took '+(candidate.load.loadMs/1000).toFixed(2)+' s and the first-use smoke check took '+
      (candidate.load.firstUseMs/1000).toFixed(2)+' s. The runtime reported '+size(candidate.load.memory.gpuOwnedBytes)+
      ' of owned GPU buffers after loading and up to '+size(activeBytes)+' during workloads. The runner read the file for SHA-256 before launch. OS file cache state and the driver’s physical footprint were unavailable.','',
    '| Workload | First visible (s) | Engine TTFT (s) | Complete (s) | Prompt tok/s | Decode tok/s | P95 token gap (ms) | Completion speedup | Candidate native parity |',
    '|---|---:|---:|---:|---:|---:|---:|---:|---|'];
  for(const name of workloads){
    const p=results.find(x=>x.name===name),r=p?.reference,c=candidateSummary.find(x=>x.name===name);
    const parity=nativeChecks[name]??[...new Set(candidate.samples.filter(x=>x.name===name).map(x=>x.parity))].join(', ');
    const difference=p?.firstDifference;
    let speed='Pending';
    if(p?.outputsAgree && parity!=='mismatch')speed=p.speedup.completionMs.toFixed(2)+'×';
    else if(p)speed=Number.isInteger(difference?.index)?'Differs at token '+difference.index:
      difference?.phase==='prefill'?'Prefill differs':'Output differs';
    const label=p?'['+name+'](reference-'+name+'.json)':name;
    lines.push('| '+[label,dual(r,c,'visibleTtftMs',1000),dual(r,c,'ttftMs',1000),dual(r,c,'completionMs',1000),dual(r,c,'promptTps'),dual(r,c,'decodeTps'),dual(r,c,'p95GapMs'),speed,parity].join(' | ')+' |');
  }
  lines.push('','A dash indicates an unavailable metric. Headless and screen-locked runs have no physical first-frame observation. Decode throughput uses the archived token-count convention. Speedups require identical deterministic outputs. Token difference indices start at zero.','',
    '[Candidate samples](candidate.json) · [CSV](candidate.csv) · [Comparison data](comparison.json) · [Frozen sources](campaign.json)');
  if(Object.keys(nativeChecks).length)lines.push('','[Native parity by workload](native-parity.json)'+
    (syntheticLink?' · [Native synthetic tokens]('+syntheticLink+')':''));
  if(hasHostSamples)lines.push('','[Mac power and thermal observations](host-observations.jsonl)');
  if(referenceSetup.length){
    const median=key=>{
      const v=referenceSetup.map(r=>r[key]).sort((a,b)=>a-b);
      return ((v[(v.length-1)>>1]+v[v.length>>1])/2000).toFixed(2);
    };
    lines.push('','Across '+referenceSetup.length+' fresh starting-engine profiles, median cold load took '+
      median('loadMs')+' s and first-use verification took '+median('firstUseMs')+' s.');
  }
  lines.push('','## Individual generation runs','','Each cell lists the three timed decode rates in run order, in tokens/s. The token counts include EOS when present.','',
    '| Prompt | Candidate output tokens per run | Starting engine | Candidate |','|---|---:|---:|---:|');
  for(const name of new Set(generation.map(s=>s.name))){
    const measured=generation.filter(s=>s.name===name),reference=referenceSetup.find(s=>s.workload===name);
    const rates=xs=>xs.map(rate=>rate.toFixed(2)).join(', ');
    lines.push('| '+[name,measured.map(s=>s.generatedTokens).join(', '),
      reference?.decodeRates?rates(reference.decodeRates):'Pending',rates(measured.map(s=>s.decodeTps))].join(' | ')+' |');
  }
  if(aggregates){
    const {observed,matched}=aggregates;
    lines.push('','Across '+observed.workloads.length+' generation prompts with completed starting-engine runs, token-weighted decode was '+
      observed.reference.tokenWeightedDecodeTps.toFixed(2)+' tok/s on the starting engine and '+observed.candidate.tokenWeightedDecodeTps.toFixed(2)+
      ' tok/s on the candidate. These figures include every generated token from those prompts.');
    if(matched)lines.push('','For identical continuations on '+matched.workloads.join(', ')+', both engines delivered '+
      matched.candidate.tokens.toLocaleString()+' timed tokens. Total reply time improved '+matched.completionSpeedup.toFixed(2)+
      '×, and token-weighted decode improved '+matched.decodeSpeedup.toFixed(2)+'×.');
  }
  if(candidate.samples.some(s=>Number.isFinite(s.textPaintMs))){
    lines.push('','## First painted answer text','',
      'The browser reported a presentation or render timestamp for answer text intersecting the viewport. Each cell lists the three timed observations in milliseconds. A dash means the browser supplied no observation.','',
      '| Workload | Engine first token (ms) | Browser text paint (ms) |','|---|---:|---:|');
    for(const name of workloads){
      const measured=candidate.samples.filter(s=>s.name===name && !s.warmup);
      if(!measured.some(s=>Number.isFinite(s.textPaintMs)))continue;
      const times=key=>measured.map(s=>Number.isFinite(s[key])?s[key].toFixed(0):'—').join(', ');
      lines.push('| '+[name,times('ttftMs'),times('textPaintMs')].join(' | ')+' |');
    }
    if(config.headless)lines.push('','These frames were presented by headless Chrome. The physical display was unavailable.');
  }
  if(proposed){
    lines.push('','## Where decode time went','',
      'These totals cover the three timed replies per prompt. Verification time includes waiting for the target GPU result. A draft contributes to delivered throughput only after the target accepts it.','',
      '| Prompt | Accepted / proposed | Positions committed per target verification | Decode time in target verification | Decode time drafting | Decode time replaying |',
      '|---|---:|---:|---:|---:|---:|');
    for(const name of new Set(generation.map(s=>s.name))){
      const measured=generation.filter(s=>s.name===name);
      const sum=key=>measured.reduce((n,s)=>n+(s.speculation?.[key]??0),0);
      const ms=measured.reduce((n,s)=>n+s.decodeMs,0);
      const share=key=>ms>0?(100*sum(key)/ms).toFixed(1)+'%':'—';
      const steps=sum('verifySteps');
      lines.push('| '+[name,sum('accepted')+' / '+sum('drafted'),steps?(sum('committedInputs')/steps).toFixed(2):'—',
        share('verifyMs'),share('draftMs'),share('replayMs')].join(' | ')+' |');
    }
  }
  if(ordinaryChat){
    const a=ordinaryChat.reference,b=ordinaryChat.candidate,seconds=v=>(v.median/1000).toFixed(3)+' s';
    lines.push('','## Ordinary chat','','With profiling disabled, both engines displayed the same 16-token reply. Median first DOM delivery went from '+
      seconds(a.firstDomMs)+' to '+seconds(b.firstDomMs)+'. Median completion went from '+seconds(a.completionMs)+' to '+seconds(b.completionMs)+
      ' ('+ordinaryChat.speedup.completionMs.toFixed(2)+'×). [Matched runs and output](ordinary-chat-comparison.json)');
  }
  if(textPaint?.reference.firstTextPaintMs && textPaint?.candidate.firstTextPaintMs){
    lines.push('','Chrome measured the first painted answer text at '+textPaint.reference.firstTextPaintMs.median.toFixed(0)+
      ' ms on the starting engine and '+textPaint.candidate.firstTextPaintMs.median.toFixed(0)+' ms on the candidate. '+
      (textPaint.headless?'This measurement used the headless browser compositor. ':'')+
      '[Text paint timings and bounds](text-paint-comparison.json)');
  }
  if(foregroundChat){
    const before=foregroundChat.reference,after=foregroundChat.candidate;
    lines.push('','With the Mac display unlocked, foreground Chrome presented the first answer text in '+
      before.firstTextPaintMs.median.toFixed(1)+' ms on the starting engine and '+after.firstTextPaintMs.median.toFixed(1)+
      ' ms on the candidate ('+foregroundChat.speedup.firstTextPaintMs.toFixed(2)+'×). The identical reply finished in '+
      (before.completionMs.median/1000).toFixed(3)+' s and '+(after.completionMs.median/1000).toFixed(3)+
      ' s respectively. [Foreground chat samples](foreground-comparison.json)');
  }
  if(stageProfile){
    const prompt=stageProfile.samples.find(s=>s.name==='ttft128')?.profile;
    if(prompt?.promptStages && prompt.promptBatches){
      const stages=prompt.promptStages,p=prompt.promptBatches;
      const ms=value=>value.toFixed(1)+' ms';
      lines.push('','## GPU profile','',
        'In the separate 128-position prefill trace, matrix projections took '+ms(stages.dot.gpuMs+stages.wideDot.gpuMs)+
        ', the ordered DeltaNet gate took '+ms(stages.bulkDecay.gpuMs)+' and the recurrent state update took '+ms(stages.bulkRecurrent.gpuMs)+
        '. The worker spent '+ms(p.embeddingMs)+' preparing embeddings and '+ms(p.encodeAndSubmitMs)+' encoding and submitting commands. '+
        p.submissions+' submissions returned '+p.resultReadbackBytes+' bytes. [GPU timestamps and traffic](stage-profile.json)');
    }
  }
  return lines.join('\n')+'\n';
}
async function publish(){
  const chatPath=join(out,'ordinary-chat-comparison.json');
  if(await exists(chatPath)){
    ordinaryChat=await json(chatPath);
    if(ordinaryChat.checkpointSha256!==candidate.checkpoint.sha256 || ordinaryChat.candidate.engine!==candidate.load.engine)
      throw Error('Ordinary chat report belongs to a different campaign.');
  }
  const profilePath=join(out,'stage-profile.json'),paintPath=join(out,'text-paint-comparison.json');
  if(!stageProfile && await exists(profilePath)){
    stageProfile=await json(profilePath);
    if(stageProfile.checkpoint.sha256!==candidate.checkpoint.sha256 || stageProfile.load.engine!==candidate.load.engine || !stageProfile.load.profile)
      throw Error('GPU profile belongs to a different campaign.');
  }
  if(!textPaint && await exists(paintPath)){
    textPaint=await json(paintPath);
    if(textPaint.checkpointSha256!==candidate.checkpoint.sha256 || textPaint.candidate.engine!==candidate.load.engine)
      throw Error('Text paint comparison belongs to a different campaign.');
  }
  const aggregates=generationComparison();
  const foregroundPath=join(out,'foreground-comparison.json');
  if(!foregroundChat && await exists(foregroundPath)){
    const report=await json(foregroundPath);
    if(report.headless || report.chrome!==candidate.chrome || report.checkpointSha256!==candidate.checkpoint.sha256 ||
      report.candidate.engine!==candidate.load.engine || !report.reference.firstTextPaintMs || !report.candidate.firstTextPaintMs)
      throw Error('Foreground chat report does not match this campaign or lacks a paint measurement.');
    for(const run of [report.reference,report.candidate]){
      const bytes=await readFile(join(out,run.path)),raw=JSON.parse(bytes);
      if(createHash('sha256').update(bytes).digest('hex')!==run.sha256 ||
        Object.entries(candidate.sourceHashes).some(([name,hash])=>raw.sourceHashes?.[name] && raw.sourceHashes[name]!==hash) ||
        raw.hostDisplay?.start!=='unlocked' || raw.hostDisplay?.end!=='unlocked' ||
        raw.runs.filter(s=>!s.warmup).some(s=>s.tabWasHidden || !(s.paintRect?.width>0 && s.paintRect.height>0 && s.firstTextPaintMs>0)))
        throw Error('Foreground chat needs an unlocked display and visible answer text in every measured run.');
    }
    foregroundChat=report;
  }
  await save(join(out,'comparison.json'),JSON.stringify({checkpoint:candidate.checkpoint,engine:candidate.load.engine,analysisSources,
    referenceSetup,generation:aggregates,results},null,2)+'\n');
  await save(join(out,'RESULTS.md'),render(aggregates));
}
await publish();
if(config.nativeEngine){
  const path=join(out,'native-synthetic.json');
  if(!await exists(path)){
    const child=spawn('python3',[join(frozen,'tools/native-synthetic.py'),'--engine',config.nativeEngine,
      '--model',config.model,'--out',path],{stdio:'inherit'});
    const code=await new Promise((ok,no)=>{child.once('error',no);child.once('exit',ok);});
    if(code!==0)throw Error('Native synthetic oracle exited with '+code);
  }
  const oracle=await json(path);
  if(oracle.checkpointSha256!==candidate.checkpoint.sha256 || JSON.stringify(oracle.inputs)!==JSON.stringify(nativeRandomIds(4096)))
    throw Error('Native checkpoint or deterministic input sequence differs.');
  for(const s of candidate.samples.filter(s=>s.kind==='synthetic')){
    const correct=s.tokens.length?JSON.stringify(s.tokens)===JSON.stringify(oracle[s.name]):s.lastId===oracle.promptLast[s.promptTokens];
    if(nativeChecks[s.name]!=='mismatch')nativeChecks[s.name]=correct?'pass':'mismatch';
  }
  syntheticLink='native-synthetic.json';
  await save(parityPath,JSON.stringify(nativeChecks,null,2)+'\n');await publish();
}
for(const name of o['candidate-only']?[]:workloads){
  const filename='reference-'+name+'.json',path=join(out,filename);
  const supplied=o['reference-directory']?join(resolve(o['reference-directory']),filename):null;
  if(supplied && !await exists(path)){
    if(o.follow && !await exists(supplied)){
      console.log('Waiting for',supplied);
      while(!await exists(supplied))await delay(10000);
    }
    if(!await exists(supplied))throw Error('Waiting for starting-engine report '+supplied);
    const original=await readFile(supplied,'utf8'),report=JSON.parse(original);
    if(report.load.engine!=='reference' || report.suite!==name)throw Error('Unexpected starting engine or workload in '+supplied);
    compareReports(report,candidate);
    await save(path,original);
  }
  const reference=await measure('reference',name,path);
  const timed=reference.samples.filter(s=>!s.warmup && s.kind==='generation');
  for(const {name,generatedTokens,decodeMs,completionMs} of timed)referenceGeneration.push({name,generatedTokens,decodeMs,completionMs});
  referenceSetup.push({workload:name,loadMs:reference.load.loadMs,firstUseMs:reference.load.firstUseMs,
    memory:reference.load.memory,decodeRates:timed.map(s=>s.decodeTps)});
  results.push(...compareReports(reference,candidate).results);
  await publish();
}
