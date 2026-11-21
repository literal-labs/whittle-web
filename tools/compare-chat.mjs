// Compare ordinary, profiling-disabled chat sessions with identical visible text.
import assert from 'node:assert/strict';
import {readFile,rename,writeFile} from 'node:fs/promises';
import {dirname,relative,resolve} from 'node:path';
import {createHash} from 'node:crypto';

const [referencePath,candidatePath,out]=process.argv.slice(2);
if(!out)throw Error('Supply reference QA JSON, candidate QA JSON and an output path.');
function summary(values){
  const sorted=values.filter(Number.isFinite).sort((a,b)=>a-b);
  if(sorted.length!==values.length || !sorted.length)return null;
  return {runs:values,min:sorted[0],median:(sorted[(sorted.length-1)>>1]+sorted[sorted.length>>1])/2,max:sorted.at(-1)};
}
async function load(path){
  const raw=await readFile(path),d=JSON.parse(raw);
  assert.equal(d.load.profile,false);assert.equal(d.load.adapter.isFallbackAdapter,false);
  assert.equal(d.runs.filter(r=>r.warmup).length,1);
  assert(d.benchmarkCancelPreservedChat && d.prefillCancelRestoredInput && d.followUpFirstUncached.index>1);
  const measured=d.runs.filter(r=>!r.warmup);assert(measured.length>=3);
  for(const run of d.runs){assert.equal(run.status,'Stopped');assert.equal(run.pieces.at(-1).n,16);}
  return {d,stats:{path:relative(dirname(resolve(out)),resolve(path)),sha256:createHash('sha256').update(raw).digest('hex'),
    engine:d.load.engine,firstDomMs:summary(measured.map(s=>s.pieces[0].ms)),
    firstFrameMs:summary(measured.map(s=>s.firstFrameMs)),firstTextPaintMs:summary(measured.map(s=>s.firstTextPaintMs)),
    completionMs:summary(measured.map(s=>s.completionMs)),
    followUpFirstUncached:d.followUpFirstUncached,shortEos:d.shortEos}};
}
const [a,b]=await Promise.all([load(referencePath),load(candidatePath)]);
assert.equal(a.d.checkpoint.sha256,b.d.checkpoint.sha256);assert.equal(a.d.chrome,b.d.chrome);
assert.equal(a.d.automation.headless,b.d.automation.headless);assert.deepEqual(a.d.gpu,b.d.gpu);
assert.equal(a.d.textPaintMethod,b.d.textPaintMethod);
if(a.d.textPaintMethod)assert.deepEqual(a.d.automation.runnerSources,b.d.automation.runnerSources);
const reply=a.d.runs[0].reply;assert(a.d.runs.concat(b.d.runs).every(s=>s.reply===reply));
const speedup={};
for(const key of ['firstDomMs','firstFrameMs','firstTextPaintMs','completionMs']){
  if(a.stats[key] && b.stats[key])speedup[key]=a.stats[key].median/b.stats[key].median;
}
const data={checkpointSha256:a.d.checkpoint.sha256,chrome:a.d.chrome,gpu:a.d.gpu,headless:a.d.automation.headless,
  reply,textPaintMethod:a.d.textPaintMethod,reference:a.stats,candidate:b.stats,speedup};
await writeFile(out+'.tmp',JSON.stringify(data,null,2)+'\n');await rename(out+'.tmp',out);
console.log(JSON.stringify(speedup));
