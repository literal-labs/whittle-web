import {generateTokens, greedy, prefill} from '../src/runtime/inference.mjs';
import {chatPrompt} from '../src/runtime/tokenizer.mjs';

export const counting = {name:'counting', kind:'regression', context:1024, limit:16, thinking:false,
  prompt:'Count from one to twenty in words, separated by commas.'};

export const probe={name:'profile-decode',kind:'synthetic',timing:'decode:0:4',context:64,seed:1};

export function nativeRandomIds(length) {
  let state = 0x9e3779b97f4a7c16n; // tg_cli's default --seed0 1
  return Array.from({length}, () => {
    state = BigInt.asUintN(64, state * 6364136223846793005n + 1442695040888963407n);
    return Number((state >> 33n) % 150000n) + 1000;
  });
}

export async function runWorkload(session, job, observe) {
  if (job.kind === 'synthetic') {
    const [phase, depth, steps] = job.timing.split(':');
    const ids = nativeRandomIds(Number(depth));
    const start = performance.now();
    let id = ids.length ? await prefill(session, ids, 0, observe) : 1000;
    const afterPrompt = performance.now();
    const tokens = [];
    if (phase === 'decode') {
      for (let i = 0; i < Number(steps); i++) {
        observe.before(i, Number(steps), 'decode');
        id = greedy(await session.eval(id));
        tokens.push(id);
      }
    }
    const end = performance.now();
    return {promptTokens:ids.length, prefillMs:afterPrompt-start,
      ttftMs:ids.length ? afterPrompt-start : null, decodeMs:phase==='decode' ? end-afterPrompt : null,
      engineMs:end-start, tokens, lastId:id, reason:'complete'};
  }
  const ids = session.model.tokenizer.encode(chatPrompt([{role:'user',content:job.prompt}], job.thinking));
  if (ids.length+job.limit > job.context) throw Error('Workload exceeds requested context.');
  if (job.inputIds) {
    const i = ids.findIndex((id,i) => id !== job.inputIds[i]);
    if (i !== -1 || ids.length !== job.inputIds.length)
      throw Error('Native prompt token mismatch at '+(i===-1 ? ids.length : i)+' for '+job.name);
  }
  return generateTokens(session, ids, 0, job.limit, observe);
}
