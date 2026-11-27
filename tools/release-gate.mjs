// A diagnostic subset or an interrupted run cannot replace the passing report.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {createHash,randomUUID} from 'node:crypto';
import {mkdtemp,readFile,rename,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {revision} from '../offline-manifest.mjs';
import {exampleQuestions} from '../tests/browser/check-example-matrix.mjs';

const root=fileURLToPath(new URL('../',import.meta.url));
const saved=join(root,'bench/results/private-workspace/example-matrix.json');
function run(...args){
  const result=spawnSync(process.execPath,args,{cwd:root,stdio:'inherit'});
  if(result.error)throw result.error;
  if(result.status!==0)throw Error(args[0]+' failed');
}
async function fingerprint(){
  const hash=createHash('sha256');
  for(const file of ['offline-manifest.mjs','tools/release-gate.mjs','tools/check-chat-tools.mjs','tools/check-offline-workspace.mjs','tests/browser/check-example-matrix.mjs','tests/browser/check-conversations.mjs','tests/browser/check-file-journey.mjs']){
    hash.update(file+'\0').update(await readFile(join(root,file)));
  }
  return hash.digest('hex');
}
function verify(report,digest){
  assert.equal(report.gateDigest,digest,'The source or gate changed. Run make check.');
  assert.equal(report.shellRevision,revision,'Stale app build');
  assert(report.originOffline&&report.browserOffline);
  // Replies sample from recorded seeds, so a run can be replayed.
  assert(Number.isInteger(report.seed)&&report.seed>0,'The report has no sampling seed');
  for(const key of ['externalRequests','unexpectedRequests','errors'])assert.deepEqual(report[key],[]);
  const cases=report.checks.examples;
  const key=r=>JSON.stringify([r.example,r.packs,r.tools,r.thinking,r.files]);
  const seen=new Set(cases.map(key));
  assert.equal(cases.length,192);assert.equal(seen.size,192);
  for(const example of Object.keys(exampleQuestions))for(const packs of [0,1,2,3])
    for(const tools of [true,false])for(const thinking of [true,false])for(const files of [true,false]){
      assert(seen.has(key({example,packs,tools,thinking,files})),'Missing example configuration');
    }
  for(const row of cases){
    assert.deepEqual(row.failures,[]);
    if(row.delivered)assert(Number.isInteger(row.delivered.seed),'A reply without a recorded seed');
  }
  assert.equal(report.checks.buttons.length,80);
  assert(report.checks.buttons.every(row=>row.failures.length===0));
  assert.equal(report.checks.liveStarters.length,7);
  assert.equal(report.checks.fileJourney.length,6);
  for(const name of ['conversations','alternateConversation']){
    assert.deepEqual(report.checks[name].failures,[]);assert.equal(report.checks[name].turns.length,8);
  }
}
const args=process.argv.slice(2);
assert(args.length===0||args.length===1&&args[0]==='--verify','Use make check or make verify-gate');
run('tools/update-offline.mjs','--check');
const digest=await fingerprint();
if(args.length){
  verify(JSON.parse(await readFile(saved,'utf8')),digest);
}else{
  const out=await mkdtemp(join(tmpdir(),'whittle-release-gate-'));
  console.log('Offline release run at '+out);
  run('tools/check-chat-tools.mjs');
  // WHITTLE_GATE_SEED replays or varies the run; the report records it.
  run('tools/check-offline-workspace.mjs','--checks','starters,file-journey,conversations,matrix','--out',out,
    '--seed',process.env.WHITTLE_GATE_SEED??'1');
  run('tools/update-offline.mjs','--check');
  assert.equal(await fingerprint(),digest,'Source changed during verification. Rerun the gate.');
  const report=JSON.parse(await readFile(join(out,'checks.json'),'utf8'));
  report.gateDigest=digest;
  verify(report,digest);
  const pending=saved+'.'+randomUUID()+'.tmp';
  await writeFile(pending,JSON.stringify(report,null,2)+'\n');await rename(pending,saved);
}
console.log('Release gate passed all 192 configurations for '+revision);
