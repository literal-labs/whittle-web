// The chat sampler against whittle-engine's (bench/fixtures/sampler.json, recorded by
// native-sampler.mjs): the same processed distribution on fixed logits, and the same
// tokens drawn from the same seeds.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {sampleToken,seededRandom,tokenDistribution} from '../src/chat/chat-settings.mjs';
import {samplerCases} from './sampler-cases.mjs';

const fixture=JSON.parse(await readFile(new URL('../bench/fixtures/sampler.json',import.meta.url),'utf8'));
const cases=samplerCases();
assert.equal(fixture.cases.length,cases.length,'Re-record the fixture: the cases changed.');
for(const [i,c] of cases.entries()){
  const want=fixture.cases[i];
  assert.equal(want.name,c.name);
  const seen=new Set(c.seen),d=tokenDistribution(c.scores,c.settings,seen);
  assert.deepEqual(d.ids,want.ids,c.name+': kept tokens');
  for(const [j,p] of d.p.entries())assert(Math.abs(p-want.p[j])<=1e-7,c.name+': probability of '+d.ids[j]);
  const random=seededRandom(c.seed),draws=[];
  for(let j=0;j<c.draws;j++)draws.push(sampleToken(c.scores,c.settings,seen,random));
  assert.deepEqual(draws,want.draws,c.name+': seeded draws');
}
// A seed reproduces a sequence; another seed gives another.
const a=seededRandom(42),b=seededRandom(42),other=seededRandom(43);
const run=f=>Array.from({length:8},f);
assert.deepEqual(run(a),run(b));
assert.notDeepEqual(run(seededRandom(42)),run(other));
console.log('Sampler matches whittle-engine '+fixture.engineRevision.slice(0,7)+' on '+cases.length+' cases (distributions and seeded draws).');
