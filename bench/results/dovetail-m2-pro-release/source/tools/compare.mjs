// Usage: node tools/compare.mjs reference.json candidate.json
// Compare only matched, deterministic, profiling-disabled warm runs.
import {readFile} from 'node:fs/promises';
import assert from 'node:assert/strict';
import {summarize} from '../bench/report.mjs';
import {pathToFileURL} from 'node:url';
export function compareReports(a,b){
  for(const d of [a,b]){
    assert.equal(d.mode,'warm');assert.equal(d.load.profile,false);
    assert.equal(d.load.adapter.isFallbackAdapter,false);
  }
  assert.equal(a.checkpoint.sha256,b.checkpoint.sha256);
  assert.equal(a.archiveSha256,b.archiveSha256);
  assert.equal(a.automation?.headless??false,b.automation?.headless??false);
  const settings=s=>{
    const {mtp,archivedMtp,...rest}=s;
    return {...rest,archivedMtp:archivedMtp??mtp};
  };
  if(a.settings && b.settings)assert.deepEqual(settings(a.settings),settings(b.settings));
  assert.equal(a.sourceHashes['bench/workloads.mjs'],b.sourceHashes['bench/workloads.mjs']);
  assert.equal(a.chrome,b.chrome);assert.deepEqual(a.gpu,b.gpu);
  assert.equal(a.load.adapter.architecture,b.load.adapter.architecture);
  const pairs=[];
  for(const name of new Set(a.samples.map(s=>s.name))){
    const as=a.samples.filter(s=>s.name===name),bs=b.samples.filter(s=>s.name===name);
    if(!bs.length)continue;
    if(a.workloads && b.workloads)assert.deepEqual(a.workloads.find(w=>w.name===name),b.workloads.find(w=>w.name===name));
    for(const s of [as,bs]){
      assert.equal(s.filter(r=>r.warmup).length,1);
      assert(s.filter(r=>!r.warmup).length>=3);
      assert(s.every(r=>r.promptTokens===as[0].promptTokens));
    }
    const compatible=as.concat(bs).every(s=>s.reason===as[0].reason && s.tokens.length===as[0].tokens.length &&
      s.tokens.every((id,i)=>id===as[0].tokens[i]) && !s.parity.startsWith('mismatch') &&
      (as[0].lastId===undefined || s.lastId===as[0].lastId));
    const am=summarize(as)[0],bm=summarize(bs)[0];
    const speedup={};
    if(compatible)for(const key of Object.keys(am.metrics)){
      const x=am.metrics[key],y=bm.metrics[key];
      if(y && x.median>0 && y.median>0)speedup[key]=key.endsWith('Ms')?x.median/y.median:y.median/x.median;
    }
    let firstDifference;
    if(!compatible){
      const start=as[0],candidate=bs[0];
      const length=Math.max(start.tokens.length,candidate.tokens.length);
      for(let index=0;index<length;index++){
        if(start.tokens[index]!==candidate.tokens[index]){
          firstDifference={index,referenceToken:start.tokens[index]??null,candidateToken:candidate.tokens[index]??null};
          break;
        }
      }
      if(!firstDifference && start.lastId!==candidate.lastId){
        firstDifference={phase:'prefill',referenceToken:start.lastId??null,candidateToken:candidate.lastId??null};
      }
    }
    pairs.push({name,outputsAgree:compatible,firstDifference,reference:am,candidate:bm,speedup});
  }
  if(!pairs.length)throw Error('No shared workloads');
  return {checkpoint:a.checkpoint,reference:a.load.engine,candidate:b.load.engine,results:pairs};
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href){
  const paths=process.argv.slice(2);
  if(paths.length!==2)throw Error('Supply the reference and candidate JSON reports.');
  const [a,b]=await Promise.all(paths.map(async path=>JSON.parse(await readFile(path,'utf8'))));
  const report=compareReports(a,b);
  console.log(JSON.stringify(report,null,2));
  if(report.results.some(p=>!p.outputsAgree))process.exitCode=2;
}
