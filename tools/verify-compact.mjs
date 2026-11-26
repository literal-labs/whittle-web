// Independently compare saved browser tokens to the checkpoint-specific CPU
// bundle and to the archived iPhone Metal outputs, including termination.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createReadStream,openAsBlob} from 'node:fs';
import {readFile,rename,writeFile} from 'node:fs/promises';
import {basename,dirname,relative,resolve} from 'node:path';
import {parseArgs} from 'node:util';
import {readHeader} from '../src/runtime/model.mjs';
import {Tokenizer,chatPrompt} from '../src/runtime/tokenizer.mjs';
import {counting} from '../bench/workloads.mjs';
import {summarize} from '../bench/report.mjs';

const {values:o}=parseArgs({options:{model:{type:'string'},report:{type:'string',multiple:true},out:{type:'string'},markdown:{type:'string'}}});
if(!o.model || !o.report?.length || !o.out)throw Error('Supply --model, one or more --report paths, and --out.');
const checkpoint=await openAsBlob(o.model),{config,tensors}=await readHeader(checkpoint);
const digest=createHash('sha256');
for await(const chunk of createReadStream(o.model))digest.update(chunk);
const checkpointSha256=digest.digest('hex');
const read=async(name,Type)=>{
  const t=tensors.get(name);
  return new Type(await checkpoint.slice(t.offset,t.offset+t.nbytes).arrayBuffer());
};
const tokenizer=new Tokenizer(...await Promise.all([
  read('tokenizer.pieces',Uint8Array),read('tokenizer.types',Uint8Array),
  read('tokenizer.special',Uint8Array),read('tokenizer.merges',Float32Array)
]));
const raw=await readFile(new URL('../bench/fixtures/compact-cpu.json',import.meta.url));
const bundle=JSON.parse(raw),archive=JSON.parse(await readFile(new URL('../bench/fixtures/ios.json',import.meta.url)));
assert.equal(bundle.modelSha256,checkpointSha256);
// The iPhone column applies only when the archive measured this checkpoint.
const archivedCheckpoint=archive.checkpoint.sha256===checkpointSha256;
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const audit={checkpoint:basename(o.model),checkpointSha256,nativeRevision:bundle.nativeRevision,cliSha256:bundle.cliSha256,
  fixtureSha256:hash(raw),archiveSha256:archive.archiveSha256,reports:[]};
let passed=true,warm;
for(const file of o.report){
  const bytes=await readFile(file),d=JSON.parse(bytes),samples=[];
  assert.equal(d.checkpoint.sha256,checkpointSha256);
  for(const s of d.samples){
    const job=[counting,...archive.jobs].find(x=>x.name===s.name);
    if(!job || job.kind==='synthetic')throw Error('Expected a natural prompt in '+file);
    const oracle=bundle.cases[s.name];
    if(!oracle?.outputIds)throw Error('Missing native CPU output for '+s.name);
    const input=tokenizer.encode(chatPrompt([{role:'user',content:job.prompt}],job.thinking));
    const nativeInput=JSON.stringify(input)===JSON.stringify(oracle.inputIds) && input.length===s.promptTokens;
    const expected=oracle.outputIds,reason=config.eos_ids.includes(expected.at(-1))?'eos':'limit';
    const at=s.tokens.findIndex((v,i)=>v!==expected[i]);
    const mismatch=at>=0?at:s.tokens.length===expected.length?null:Math.min(s.tokens.length,expected.length);
    const nativeOutput=mismatch===null && s.reason===reason;
    const archived=!archivedCheckpoint?null:job.archiveOutputIds?JSON.stringify(s.tokens)===JSON.stringify(job.archiveOutputIds):
      job.archiveTextSha256?s.outputTextSha256===job.archiveTextSha256 && s.tokens.length===job.archiveGeneratedCount:null;
    samples.push({name:s.name,round:s.round,warmup:s.warmup,promptTokens:input.length,outputTokens:s.tokens.length,
      nativeInput,nativeOutput,reason:s.reason,expectedReason:reason,archivedIosOutput:archived,
      ...(mismatch!==null?{firstDifference:{index:mismatch,actual:s.tokens[mismatch]??null,expected:expected[mismatch]??null}}:{})});
    if(!nativeInput||!nativeOutput)passed=false;
  }
  audit.reports.push({file:relative(dirname(resolve(o.out)),resolve(file)),sha256:hash(bytes),engine:d.load.engine,samples});
  if(o.markdown && d.suite==='generation' && d.mode==='warm'){
    assert(!warm,'Supply only one warm four-prompt report for the Markdown comparison');
    assert.equal(d.load.profile,false);
    assert.equal(d.archiveSha256,archive.archiveSha256);
    warm={d,samples,file};
  }
}
await writeFile(o.out+'.tmp',JSON.stringify(audit,null,2)+'\n');await rename(o.out+'.tmp',o.out);
if(o.markdown){
  assert(warm,'Markdown comparison requires a warm four-prompt generation report');
  const {d,samples,file}=warm,stats=summarize(d.samples);
  const m=archive.nativeMeasurements,phone=[m.generation,m.drafting.mtp1,m.drafting.mtp2];
  const lines=['# Whittle on the archived iPhone checkpoint','',
    d.chrome+' on '+d.gpu[0].deviceString+' ran '+d.load.engine+'. The archive used '+m.phone.device+' with the '+m.phone.gpu+' on iOS '+m.phone.os+'. Both loaded `'+checkpointSha256+'`.','',
    'Chrome medians use three timed runs after a separate warm-up, with fresh conversation state each time. The iPhone columns give the archived native decode measurements. Both follow the archive’s greedy 512-token-or-EOS limit.','',
    '| Prompt | Browser engine TTFT (s) | Browser completion (s) | Browser prompt tok/s | Browser decode tok/s, three runs | iPhone no draft | iPhone MTP 1 | iPhone MTP 2 | Same output as iPhone no draft |',
    '|---|---:|---:|---:|---|---:|---:|---:|---|'];
  for(const job of archive.jobs.filter(j=>j.kind==='generation')){
    const name=job.name.replace(/^gen_mtp0_|_greedy$/g,''),all=d.samples.filter(s=>s.name===job.name),runs=all.filter(s=>!s.warmup);
    assert.equal(all.length,4);assert.equal(runs.length,3);
    const metric=stats.find(s=>s.name===job.name).metrics;
    const rates=phone.map(group=>group.runs.find(r=>r.prompt===name).tps.toFixed(2));
    const same=samples.filter(s=>s.name===job.name).every(s=>s.archivedIosOutput===true);
    lines.push('| '+[name,(metric.ttftMs.median/1000).toFixed(3),(metric.completionMs.median/1000).toFixed(3),
      metric.promptTps.median.toFixed(2),runs.map(s=>s.decodeTps.toFixed(2)).join(', '),...rates,same?'Yes':'Differs'].join(' | ')+' |');
  }
  const runs=d.samples.filter(s=>!s.warmup),tokens=runs.reduce((n,s)=>n+s.tokens.length,0);
  const weighted=1000*tokens/runs.reduce((n,s)=>n+s.decodeMs,0);
  const exact=samples.filter(s=>s.nativeInput && s.nativeOutput).length;
  const link=path=>encodeURI(relative(dirname(resolve(o.markdown)),resolve(path)));
  lines.push('','Chrome delivered '+tokens.toLocaleString()+' timed output tokens at **'+weighted.toFixed(2)+' tok/s** weighted. The iPhone archived '+phone.map(g=>g.tps_weighted.toFixed(2)).join(' / ')+' tok/s weighted for no draft, MTP 1 and MTP 2 respectively.','',
    'The independent compact CPU reproduced the browser inputs, tokens and termination on '+exact+' of '+samples.length+' samples including warm-ups. The iPhone output column compares archived text and token count.','',
    '[Browser samples]('+link(file)+') · [Independent token audit]('+link(o.out)+')');
  await writeFile(o.markdown+'.tmp',lines.join('\n')+'\n');await rename(o.markdown+'.tmp',o.markdown);
}
console.log('Saved',o.out,'native parity',passed?'pass':'mismatch');if(!passed)process.exitCode=2;
